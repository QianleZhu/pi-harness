import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  type Agent,
  type AgentMessage,
  type AgentTool,
  ApprovalDecision,
  type ApprovalRequestedData,
  type ApprovalResolvedData,
  createAgent,
  type HarnessEvent,
  HarnessEventType,
  type InputExpiredData,
  type InputRequestedData,
  type InputResolvedData,
  type StreamFn,
  selectActiveSessionEvents,
} from "@pi-harness/agent-runtime";
import { ApprovalPolicy } from "@pi-harness/policy";
import type { Api, Model } from "@pi-harness/providers";
import { isPlainObject } from "es-toolkit";
import { type Static, Type } from "typebox";
import {
  buildSchedulerSystemPrompt,
  SCHEDULER_COMPACTION_SUMMARY_PROMPT,
} from "../prompts/scheduler/scheduler-prompt.js";
import {
  BoardTaskStatus,
  SchedulerCardKind,
  SchedulerCardStatus,
  SchedulerMessageRole,
  TaskCenterEventType,
} from "../schemas/board-task.js";
import {
  SchedulerTraceCompactionMode,
  SchedulerTraceInputKind,
  SchedulerTraceStatus,
  type SchedulerTraceStep,
  SchedulerTraceStepKind,
  SchedulerTraceStepStatus,
  type SchedulerTraceTurn,
  type SchedulerTraceUsage,
} from "../schemas/scheduler-trace.js";
import { SchedulerInboxKind, SchedulerInboxStatus } from "../schemas/task-worker.js";
import type { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import type { BoardTaskRepository } from "../storage/board-task-repository.js";
import type {
  SessionRepository,
  WorkspaceRecord,
  WorkspaceRepository,
} from "../storage/database.js";
import type {
  SchedulerInboxRecord,
  SchedulerMessagePage,
  SchedulerMessageRecord,
  SchedulerRepository,
} from "../storage/scheduler-repository.js";
import {
  SchedulerSegmentEntryKind,
  type SchedulerSegmentStore,
} from "../storage/scheduler-segment-store.js";
import type { SchedulerTraceStore } from "../storage/scheduler-trace-store.js";
import type { SessionEventStore } from "../storage/session-event-store.js";
import type { TaskSessionRepository } from "../storage/task-session-repository.js";
import { runSchedulerHybridCompaction } from "../utils/scheduler-compaction.js";
import { formatLocalDate, sanitizeSchedulerTraceText } from "../utils/scheduler-trace.js";
import type { BoardTaskDetailView, BoardTaskService, BoardTaskView } from "./board-task-service.js";
import type {
  SchedulerMemoryPromptSnapshot,
  SchedulerMemoryService,
} from "./scheduler-memory-service.js";
import type { SlotSnapshot } from "./session-slot-scheduler.js";
import type { TaskWorkerService } from "./task-worker-service.js";

const MAX_COMPACT_TASKS_IN_PROMPT = 20;
const MAX_USER_MESSAGES_PER_BATCH = 10;
const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const QUEUE_PAUSED_CARD_REF_ID = "daemon_restarted";

export interface SchedulerResolvedModel {
  model: Model<Api>;
  streamFn: StreamFn;
  thinkingLevel?: string;
}

export interface SubmitSchedulerUserMessageInput {
  mentionedTaskIds?: readonly string[];
  replyToMessageId?: string | null;
  text: string;
}

export interface SchedulerStateSnapshot {
  activeSegmentId: string;
  isTyping: boolean;
  latestSeq: number;
}

interface ActiveSchedulerTurn {
  agent: Agent | null;
  claimedInboxIds: string[];
  inToolExecution: boolean;
  latestUserMessageId: string;
  latestUserMessageSeq: number;
  providerId: string | null;
  steeredInputs: Array<{
    imMessageId: string;
    inboxId: string;
    text: string;
  }>;
  turnId: string;
}

export class SchedulerServiceError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SchedulerServiceError";
  }
}

const ListSessionsParams = Type.Object({
  limit: Type.Optional(Type.Integer({ maximum: 50, minimum: 1 })),
  unlinkedOnly: Type.Optional(Type.Boolean()),
  workspaceId: Type.Optional(Type.String({ maxLength: 120 })),
});
type ListSessionsInput = Static<typeof ListSessionsParams>;

const SearchTasksParams = Type.Object({
  includeArchived: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Integer({ maximum: 20, minimum: 1 })),
  query: Type.Optional(Type.String({ maxLength: 200 })),
  status: Type.Optional(Type.String({ maxLength: 40 })),
  workspaceId: Type.Optional(Type.String({ maxLength: 120 })),
});
type SearchTasksInput = Static<typeof SearchTasksParams>;

const GetTaskDetailParams = Type.Object({
  taskId: Type.String({ maxLength: 120, minLength: 1 }),
});
type GetTaskDetailInput = Static<typeof GetTaskDetailParams>;

const ReadSessionRecentMessagesParams = Type.Object({
  limit: Type.Optional(Type.Integer({ maximum: 30, minimum: 1 })),
  sessionId: Type.String({ maxLength: 120, minLength: 1 }),
});
type ReadSessionRecentMessagesInput = Static<typeof ReadSessionRecentMessagesParams>;

const CreateTaskParams = Type.Object({
  approvalPolicy: Type.Optional(
    Type.Union(
      [
        Type.Literal(ApprovalPolicy.REQUEST_APPROVAL),
        Type.Literal(ApprovalPolicy.AUTO_APPROVE),
        Type.Literal(ApprovalPolicy.FULL_ACCESS),
      ],
      {
        description:
          "仅当用户明确要求调整审批档位（例如要求逐步人工审批）时才指定；默认不传即 full_access（完全访问权限），严禁自行降级为 request_approval。",
      },
    ),
  ),
  existingSessionId: Type.Optional(Type.String({ maxLength: 120, minLength: 1 })),
  instruction: Type.String({ maxLength: 8_000, minLength: 1 }),
  objective: Type.Optional(Type.String({ maxLength: 2_000 })),
  roleLabel: Type.Optional(Type.String({ maxLength: 80 })),
  title: Type.String({ maxLength: 160, minLength: 1 }),
  workspaceId: Type.Optional(Type.String({ maxLength: 120, minLength: 1 })),
});
type CreateTaskToolInput = Static<typeof CreateTaskParams>;

const SendToTaskWorkerParams = Type.Object({
  instruction: Type.String({ maxLength: 8_000, minLength: 1 }),
  mode: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("follow_up")])),
  taskId: Type.String({ maxLength: 120, minLength: 1 }),
});
type SendToTaskWorkerInput = Static<typeof SendToTaskWorkerParams>;

const AttachSessionToTaskParams = Type.Object({
  readOnlyHint: Type.Optional(Type.Boolean()),
  roleLabel: Type.Optional(Type.String({ maxLength: 80 })),
  sessionId: Type.String({ maxLength: 120, minLength: 1 }),
  taskId: Type.String({ maxLength: 120, minLength: 1 }),
});
type AttachSessionToTaskInput = Static<typeof AttachSessionToTaskParams>;

const UpdateTaskMetaParams = Type.Object({
  approvalPolicy: Type.Optional(
    Type.Union(
      [
        Type.Literal(ApprovalPolicy.REQUEST_APPROVAL),
        Type.Literal(ApprovalPolicy.AUTO_APPROVE),
        Type.Literal(ApprovalPolicy.FULL_ACCESS),
        Type.Null(),
      ],
      {
        description: "仅当用户明确要求变更任务审批档位时才传；不要自行降级为 request_approval。",
      },
    ),
  ),
  archived: Type.Optional(Type.Boolean()),
  objective: Type.Optional(Type.String({ maxLength: 2_000 })),
  status: Type.Optional(Type.Literal(BoardTaskStatus.COMPLETED)),
  taskId: Type.String({ maxLength: 120, minLength: 1 }),
  title: Type.Optional(Type.String({ maxLength: 160, minLength: 1 })),
});
type UpdateTaskMetaInput = Static<typeof UpdateTaskMetaParams>;

const StopTaskParams = Type.Object({
  cancelQueued: Type.Optional(Type.Boolean()),
  taskId: Type.String({ maxLength: 120, minLength: 1 }),
});
type StopTaskToolInput = Static<typeof StopTaskParams>;

const StopSessionParams = Type.Object({
  sessionId: Type.String({ maxLength: 120, minLength: 1 }),
});
type StopSessionToolInput = Static<typeof StopSessionParams>;

const ReadMemoryParams = Type.Object({
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
type ReadMemoryInput = Static<typeof ReadMemoryParams>;

const WriteMemoryParams = Type.Object({
  content: Type.String({ maxLength: 524_288 }),
  expectedRevision: Type.Union([Type.String({ pattern: "^[a-f0-9]{64}$" }), Type.Null()]),
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
type WriteMemoryInput = Static<typeof WriteMemoryParams>;

const DeleteMemoryParams = Type.Object({
  expectedRevision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
type DeleteMemoryInput = Static<typeof DeleteMemoryParams>;

const SplitContextParams = Type.Object({
  reason: Type.String({ maxLength: 400, minLength: 1 }),
});
type SplitContextInput = Static<typeof SplitContextParams>;

function formatWorkspaceName(workspace: WorkspaceRecord | null): string {
  if (!workspace) return "未指定项目";
  return workspace.name?.trim() || basename(workspace.rootPath);
}

function asToolResult(value: unknown) {
  return {
    content: [{ text: JSON.stringify(value), type: "text" as const }],
    details: value,
  };
}

function extractFinalAssistantText(messages: readonly AgentMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const text = message.content
      .flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
      .filter((part) => part.length > 0)
      .join("\n\n")
      .trim();
    if (text.length > 0) return text;
  }
  return "";
}

function sumAssistantUsage(messages: readonly AgentMessage[]): SchedulerTraceUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let hasCost = false;

  for (const message of messages) {
    if (message.role !== "assistant") continue;
    inputTokens += message.usage.input;
    outputTokens += message.usage.output;
    cacheReadTokens += message.usage.cacheRead;
    cacheWriteTokens += message.usage.cacheWrite;
    totalTokens += message.usage.totalTokens;
    if (message.usage.cost?.total !== undefined && Number.isFinite(message.usage.cost.total)) {
      costUsd += message.usage.cost.total;
      hasCost = true;
    }
  }

  return {
    cacheReadTokens,
    cacheWriteTokens,
    ...(hasCost ? { costUsd } : {}),
    inputTokens,
    outputTokens,
    totalTokens: Math.max(totalTokens, inputTokens + outputTokens),
  };
}

function extractCompactSessionMessage(event: HarnessEvent): {
  role: string;
  text: string;
  timestamp: number;
} | null {
  if (event.type !== HarnessEventType.MESSAGE_COMPLETED || !isPlainObject(event.data)) {
    return null;
  }
  const role = typeof event.data.role === "string" ? event.data.role : null;
  if (role !== "user" && role !== "assistant") return null;
  let text = "";
  if (typeof event.data.displayText === "string" && event.data.displayText.trim().length > 0) {
    text = event.data.displayText.trim();
  } else if (typeof event.data.content === "string") {
    text = event.data.content.trim();
  } else if (Array.isArray(event.data.content)) {
    text = event.data.content
      .flatMap((part) =>
        isPlainObject(part) && part.type === "text" && typeof part.text === "string"
          ? [part.text.trim()]
          : [],
      )
      .filter((part) => part.length > 0)
      .join("\n");
  }
  if (!text) return null;
  return {
    role,
    text: sanitizeSchedulerTraceText(text, 600),
    timestamp: event.timestamp,
  };
}

/**
 * 第 1 层常驻调度 Agent（纯用户对话快响应）：
 * - scheduler_inbox 仅承接用户 IM 消息，绝不被任务结果堵塞；
 * - 同一分段内缓存 Pizza 记忆快照以利 Prompt Cache；切段（split_scheduler_context）或重启重载；
 * - 段内执行 Hybrid 压缩（mask -> rolling_summary）；
 * - 工具步间支持 steer 吸收用户插话，穿插卡片时自动 reply_to_message_id 锚定；
 * - 同时桥接 0 延迟审批/提问/重启暂停直推卡片与原地更新。
 */
export class SchedulerService {
  private cachedMemorySnapshot: {
    segmentId: string;
    snapshot: SchedulerMemoryPromptSnapshot;
  } | null = null;
  private activeTurn: ActiveSchedulerTurn | null = null;
  private drainPromise: Promise<void> | null = null;
  private isClosed = false;

  public constructor(
    private readonly scheduler: SchedulerRepository,
    private readonly segmentStore: SchedulerSegmentStore,
    private readonly traces: SchedulerTraceStore,
    private readonly memory: SchedulerMemoryService,
    private readonly boardTasks: BoardTaskRepository,
    private readonly taskSessions: TaskSessionRepository,
    private readonly sessions: SessionRepository,
    private readonly workspaces: WorkspaceRepository,
    private readonly eventStore: Pick<SessionEventStore, "load">,
    private readonly broker: TaskCenterEventBroker,
    private readonly boardTaskService: Pick<
      BoardTaskService,
      "attachSession" | "createTask" | "get" | "list" | "stop" | "update"
    >,
    private readonly taskWorkers: Pick<
      TaskWorkerService,
      "dispatchTaskObjective" | "steerTask" | "stopTask"
    >,
    private readonly getSlotSnapshot: () => SlotSnapshot,
    private readonly stopSessionById: (sessionId: string) => boolean,
    private readonly resolveModel: () => Promise<SchedulerResolvedModel>,
    private readonly onError: (
      error: unknown,
      context: { phase: string; turnId?: string },
    ) => void = () => undefined,
  ) {}

  public isTyping(): boolean {
    return this.activeTurn !== null;
  }

  public isProviderActive(providerId: string): boolean {
    return this.activeTurn?.providerId === providerId;
  }

  public getState(): SchedulerStateSnapshot {
    const contextState = this.scheduler.getContextState();
    return {
      activeSegmentId: contextState.activeSegmentId,
      isTyping: this.isTyping(),
      latestSeq: this.scheduler.getLatestSeq(),
    };
  }

  public listMessages(options: { beforeSeq?: number; limit?: number } = {}): SchedulerMessagePage {
    return this.scheduler.listMessages(options);
  }

  /** 用户发送 IM 消息：原子落库并广播 im.message_created，立刻返回不阻塞输入框。 */
  public submitUserMessage(input: SubmitSchedulerUserMessageInput): SchedulerMessageRecord {
    const text = input.text.trim();
    if (!text) {
      throw new SchedulerServiceError("SCHEDULER_MESSAGE_EMPTY", "消息内容不能为空");
    }
    if (input.replyToMessageId !== undefined && input.replyToMessageId !== null) {
      const target = this.scheduler.findMessageById(input.replyToMessageId);
      if (!target) {
        throw new SchedulerServiceError("SCHEDULER_REPLY_TARGET_NOT_FOUND", "引用的消息不存在");
      }
    }

    const now = Date.now();
    const { inbox, message } = this.scheduler.runInImmediateTransaction(() => {
      const appended = this.scheduler.appendMessage({
        createdAt: now,
        ...(input.mentionedTaskIds === undefined
          ? {}
          : { mentionedTaskIds: input.mentionedTaskIds }),
        ...(input.replyToMessageId === undefined
          ? {}
          : { replyToMessageId: input.replyToMessageId }),
        role: SchedulerMessageRole.USER,
        text,
      });
      const createdInbox = this.scheduler.enqueueInbox({
        createdAt: now,
        imMessageId: appended.message.id,
        kind: SchedulerInboxKind.USER_MESSAGE,
        payload: {
          mentionedTaskIds: [...appended.message.mentionedTaskIds],
          replyToMessageId: appended.message.replyToMessageId,
          seq: appended.message.seq,
          text: appended.message.text,
        },
      });
      return { inbox: createdInbox, message: appended.message };
    });

    this.broker.publish(TaskCenterEventType.IM_MESSAGE_CREATED, message, now);

    // 若调度 Agent 正在工具步间循环中，使用 pi-agent-core steer 吸收用户插话
    const active = this.activeTurn;
    if (active?.inToolExecution && active.agent !== null) {
      this.scheduler.markInboxProcessed(
        [inbox.id],
        SchedulerInboxStatus.DONE,
        Date.now(),
        active.turnId,
      );
      active.claimedInboxIds.push(inbox.id);
      active.latestUserMessageId = message.id;
      active.latestUserMessageSeq = message.seq;
      active.steeredInputs.push({
        imMessageId: message.id,
        inboxId: inbox.id,
        text,
      });
      active.agent.steer({
        content: this.formatSingleUserPromptLine(
          message.id,
          text,
          message.mentionedTaskIds,
          message.replyToMessageId,
        ),
        role: "user",
        timestamp: now,
      });
      return message;
    }

    this.triggerDrain();
    return message;
  }

  /** 用户手动关闭/忽略 IM 提示卡片。 */
  public dismissCard(messageId: string): SchedulerMessageRecord {
    const existing = this.scheduler.findMessageById(messageId);
    if (!existing || existing.cardKind === null) {
      throw new SchedulerServiceError("SCHEDULER_CARD_NOT_FOUND", "目标卡片不存在");
    }
    const now = Date.now();
    const updated = this.scheduler.updateCardStatusById(
      messageId,
      SchedulerCardStatus.DISMISSED,
      now,
    );
    if (!updated) {
      throw new SchedulerServiceError("SCHEDULER_CARD_NOT_FOUND", "目标卡片不存在");
    }
    this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, updated, now);
    return updated;
  }

  /** 0 延迟直推审批/提问卡片与原地状态更新（不绕调度 Agent 模型）。 */
  public async handleSessionHarnessEvent(event: HarnessEvent): Promise<void> {
    if (
      event.type !== HarnessEventType.APPROVAL_REQUESTED &&
      event.type !== HarnessEventType.APPROVAL_RESOLVED &&
      event.type !== HarnessEventType.INPUT_REQUESTED &&
      event.type !== HarnessEventType.INPUT_RESOLVED &&
      event.type !== HarnessEventType.INPUT_EXPIRED
    ) {
      return;
    }

    const link = this.taskSessions.findBySessionId(event.sessionId);
    if (!link) return;
    const task = this.boardTasks.find(link.taskId);
    if (!task || task.archivedAt !== null) return;

    if (event.type === HarnessEventType.APPROVAL_REQUESTED && isPlainObject(event.data)) {
      const data = event.data as unknown as ApprovalRequestedData;
      const expiresAt =
        typeof data.expiresAt === "number" ? data.expiresAt : event.timestamp + APPROVAL_TIMEOUT_MS;
      const summary = data.summary || `需要批准 ${data.toolName}`;
      const appended = this.scheduler.appendMessage({
        cardKind: SchedulerCardKind.APPROVAL_REQUEST,
        cardPayload: {
          approvalId: data.approvalId,
          expiresAt,
          risk: data.risk,
          ...(event.runId === undefined ? {} : { runId: event.runId }),
          sessionId: event.sessionId,
          summary,
          target: data.target,
          taskId: task.id,
          taskTitle: task.title,
          toolName: data.toolName,
        },
        cardRefId: data.approvalId,
        cardStatus: SchedulerCardStatus.ACTIVE,
        createdAt: event.timestamp,
        mentionedTaskIds: [task.id],
        role: SchedulerMessageRole.SYSTEM,
        text: `任务「${task.title}」请求批准操作：${summary}`,
      });
      this.broker.publish(
        TaskCenterEventType.IM_MESSAGE_CREATED,
        appended.message,
        event.timestamp,
      );
      await this.appendSilentNotice(
        "approval_bridge",
        task.id,
        appended.message.id,
        summary,
        `[审批请求已直推 IM] 任务「${task.title}」(${task.id}) 请求批准 ${data.toolName}：${summary}`,
        event.timestamp,
      );
      return;
    }

    if (event.type === HarnessEventType.APPROVAL_RESOLVED && isPlainObject(event.data)) {
      const data = event.data as unknown as ApprovalResolvedData;
      const status =
        data.decision === ApprovalDecision.EXPIRED
          ? SchedulerCardStatus.EXPIRED
          : SchedulerCardStatus.RESOLVED;
      const updated = this.scheduler.updateCardStatusByRef(
        SchedulerCardKind.APPROVAL_REQUEST,
        data.approvalId,
        status,
        event.timestamp,
        { decision: data.decision, resolvedAt: event.timestamp },
      );
      for (const message of updated) {
        this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, message, event.timestamp);
      }
      return;
    }

    if (event.type === HarnessEventType.INPUT_REQUESTED && isPlainObject(event.data)) {
      const data = event.data as unknown as InputRequestedData;
      const firstQuestion = data.questions[0]?.question ?? "需要你确认一项选择";
      const appended = this.scheduler.appendMessage({
        cardKind: SchedulerCardKind.INPUT_REQUEST,
        cardPayload: {
          inputId: data.inputId,
          kind: data.kind,
          questions: data.questions,
          ...(event.runId === undefined ? {} : { runId: event.runId }),
          sessionId: event.sessionId,
          taskId: task.id,
          taskTitle: task.title,
        },
        cardRefId: data.inputId,
        cardStatus: SchedulerCardStatus.ACTIVE,
        createdAt: event.timestamp,
        mentionedTaskIds: [task.id],
        role: SchedulerMessageRole.SYSTEM,
        text: `任务「${task.title}」等待你的回复：${firstQuestion}`,
      });
      this.broker.publish(
        TaskCenterEventType.IM_MESSAGE_CREATED,
        appended.message,
        event.timestamp,
      );
      await this.appendSilentNotice(
        "input_bridge",
        task.id,
        appended.message.id,
        firstQuestion,
        `[提问请求已直推 IM] 任务「${task.title}」(${task.id}) 等待用户回复：${firstQuestion}`,
        event.timestamp,
      );
      return;
    }

    if (event.type === HarnessEventType.INPUT_RESOLVED && isPlainObject(event.data)) {
      const data = event.data as unknown as InputResolvedData;
      const updated = this.scheduler.updateCardStatusByRef(
        SchedulerCardKind.INPUT_REQUEST,
        data.inputId,
        SchedulerCardStatus.RESOLVED,
        event.timestamp,
        { action: data.action, resolvedAt: event.timestamp },
      );
      for (const message of updated) {
        this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, message, event.timestamp);
      }
      return;
    }

    if (event.type === HarnessEventType.INPUT_EXPIRED && isPlainObject(event.data)) {
      const data = event.data as unknown as InputExpiredData;
      const updated = this.scheduler.updateCardStatusByRef(
        SchedulerCardKind.INPUT_REQUEST,
        data.inputId,
        SchedulerCardStatus.EXPIRED,
        event.timestamp,
        { expiredAt: event.timestamp },
      );
      for (const message of updated) {
        this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, message, event.timestamp);
      }
    }
  }

  /** daemon 重启发现暂停队列时写入提示卡片（过期旧同卡）。 */
  public publishQueuePausedNotice(pausedCount: number): SchedulerMessageRecord | null {
    if (pausedCount <= 0) return null;
    const now = Date.now();
    const appended = this.scheduler.appendMessage({
      cardKind: SchedulerCardKind.QUEUE_PAUSED_NOTICE,
      cardPayload: { pausedCount },
      cardRefId: QUEUE_PAUSED_CARD_REF_ID,
      cardStatus: SchedulerCardStatus.ACTIVE,
      createdAt: now,
      expireActiveCard: {
        cardKind: SchedulerCardKind.QUEUE_PAUSED_NOTICE,
        cardRefId: QUEUE_PAUSED_CARD_REF_ID,
      },
      role: SchedulerMessageRole.SYSTEM,
      text: `检测到 ${pausedCount} 条重启前待执行消息，已暂停自动发车。`,
    });
    for (const expired of appended.expiredMessages) {
      this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, expired, now);
    }
    this.broker.publish(TaskCenterEventType.IM_MESSAGE_CREATED, appended.message, now);
    return appended.message;
  }

  public resolveQueuePausedNotices(): void {
    const now = Date.now();
    const updated = this.scheduler.updateCardStatusByRef(
      SchedulerCardKind.QUEUE_PAUSED_NOTICE,
      QUEUE_PAUSED_CARD_REF_ID,
      SchedulerCardStatus.RESOLVED,
      now,
      { resolvedAt: now },
    );
    for (const message of updated) {
      this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, message, now);
    }
  }

  /** 任务确认完成、归档、删除或打回时，原地将旧待验收/失败卡片更新为 resolved。 */
  public resolveTaskActionCards(taskId: string, resolution: string): void {
    const now = Date.now();
    const updated = [
      ...this.scheduler.updateCardStatusByRef(
        SchedulerCardKind.TASK_CONFIRMATION,
        taskId,
        SchedulerCardStatus.RESOLVED,
        now,
        { resolution, resolvedAt: now },
      ),
      ...this.scheduler.updateCardStatusByRef(
        SchedulerCardKind.TASK_FAILURE,
        taskId,
        SchedulerCardStatus.RESOLVED,
        now,
        { resolution, resolvedAt: now },
      ),
    ];
    for (const message of updated) {
      this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, message, now);
    }
  }

  /** 启动时若存在上次中断未处理完的用户消息，立刻继续消费。 */
  public resumePendingUserMessagesOnStartup(): void {
    const recovered = this.scheduler.recoverProcessingInboxOnStartup(Date.now());
    const pending = this.scheduler.listPendingInbox(SchedulerInboxKind.USER_MESSAGE);
    if (recovered > 0 || pending.length > 0) {
      this.triggerDrain();
    }
  }

  public async waitForIdle(): Promise<void> {
    if (this.drainPromise !== null) {
      await this.drainPromise;
    }
  }

  public async close(): Promise<void> {
    this.isClosed = true;
    this.activeTurn?.agent?.abort();
    await this.waitForIdle();
  }

  private triggerDrain(): void {
    if (this.isClosed || this.drainPromise !== null) return;
    this.drainPromise = this.drainLoop().finally(() => {
      this.drainPromise = null;
      if (
        !this.isClosed &&
        this.scheduler.listPendingInbox(SchedulerInboxKind.USER_MESSAGE).length > 0
      ) {
        this.triggerDrain();
      }
    });
  }

  private async drainLoop(): Promise<void> {
    while (!this.isClosed) {
      const claimed = this.scheduler.claimPendingUserMessages(
        MAX_USER_MESSAGES_PER_BATCH,
        Date.now(),
      );
      if (claimed.length === 0) break;
      await this.executeUserBatchTurn(claimed);
    }
  }

  private async executeUserBatchTurn(batch: readonly SchedulerInboxRecord[]): Promise<void> {
    const turnId = randomUUID();
    const startedAt = Date.now();
    const localDate = formatLocalDate(startedAt);
    const contextState = this.scheduler.getContextState();
    const segmentId = contextState.activeSegmentId;
    const steps: SchedulerTraceStep[] = [];
    const dispatchedTasks: Array<{
      action: string;
      sessionId?: string;
      taskId: string;
      taskTitle?: string;
    }> = [];
    const replyMessageIds: string[] = [];

    const lastClaimed = batch.at(-1);
    const lastClaimedSeq =
      typeof lastClaimed?.payload.seq === "number"
        ? lastClaimed.payload.seq
        : this.scheduler.getLatestSeq();
    const activeTurn: ActiveSchedulerTurn = {
      agent: null,
      claimedInboxIds: batch.map((item) => item.id),
      inToolExecution: false,
      latestUserMessageId: lastClaimed?.imMessageId ?? "",
      latestUserMessageSeq: lastClaimedSeq,
      providerId: null,
      steeredInputs: [],
      turnId,
    };
    this.activeTurn = activeTurn;
    this.broker.publish(
      TaskCenterEventType.SCHEDULER_STATE_CHANGED,
      {
        activeSegmentId: segmentId,
        isTyping: true,
        latestSeq: this.scheduler.getLatestSeq(),
      },
      startedAt,
    );

    const recordStep = (
      kind: SchedulerTraceStepKind,
      label: string,
      stepStart: number,
      status: SchedulerTraceStepStatus = SchedulerTraceStepStatus.OK,
      detail?: Record<string, unknown>,
    ) => {
      const ended = Date.now();
      steps.push({
        ...(detail === undefined ? {} : { detail }),
        durationMs: Math.max(0, ended - stepStart),
        endedAt: ended,
        index: steps.length,
        kind,
        label,
        startedAt: stepStart,
        status,
        stepId: randomUUID(),
      });
    };

    recordStep(
      SchedulerTraceStepKind.INPUT,
      `处理 ${batch.length} 条用户消息`,
      startedAt,
      SchedulerTraceStepStatus.OK,
      { inboxIds: batch.map((item) => item.id) },
    );

    let providerId = "unknown";
    let modelId = "unknown";
    let thinkingLevel: string | undefined;
    let compactionMode: SchedulerTraceCompactionMode = SchedulerTraceCompactionMode.NONE;
    let estimatedPromptTokens: number | undefined;
    let didSplitContext = false;
    let loadedMemorySources: string[] = [];
    let compactTaskCount = 0;
    let workspaceCount = 0;
    let usage: SchedulerTraceUsage = {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    };

    try {
      // 1. Load model + Pizza memory snapshot (cached within activeSegmentId) + segment history
      const memoryStart = Date.now();
      const [resolvedModel, memorySnapshot, segmentEntries, taskViews] = await Promise.all([
        this.resolveModel(),
        this.loadSegmentMemorySnapshot(segmentId),
        this.segmentStore.loadEntries(segmentId),
        this.boardTaskService.list({ includeArchived: false }),
      ]);
      providerId = resolvedModel.model.provider;
      modelId = resolvedModel.model.id;
      thinkingLevel = resolvedModel.thinkingLevel;
      activeTurn.providerId = providerId;
      loadedMemorySources = ["SOUL.md", "memory/user-profile.md", "memory/_index.md"];
      recordStep(
        SchedulerTraceStepKind.MEMORY_LOAD,
        "加载分段记忆快照",
        memoryStart,
        SchedulerTraceStepStatus.OK,
        {
          loadedMemorySources,
          segmentId,
        },
      );

      const allWorkspaces = this.workspaces.list();
      workspaceCount = allWorkspaces.length;
      const compactTasks = taskViews.slice(0, MAX_COMPACT_TASKS_IN_PROMPT);
      compactTaskCount = compactTasks.length;

      const buildPromptWithSummary = (rollingSummary: string) =>
        buildSchedulerSystemPrompt({
          isSoulInitialized: memorySnapshot.isSoulInitialized,
          reconciledIndex: memorySnapshot.reconciledIndex,
          rollingSummary,
          slots: this.getSlotSnapshot(),
          soulContent: memorySnapshot.soulContent,
          tasks: compactTasks.map((task) => ({
            attentionKind: task.attentionKind,
            sessions: task.sessions.map((session) => ({
              executionStatus: session.executionStatus,
              roleLabel: session.roleLabel,
              sessionId: session.sessionId,
              workspaceName: session.workspaceName,
            })),
            status: task.status,
            summary: task.summary,
            taskId: task.id,
            title: task.title,
          })),
          userProfileContent: memorySnapshot.userProfileContent,
          workspaces: allWorkspaces.map((ws) => ({
            id: ws.id,
            name: formatWorkspaceName(ws),
          })),
        });

      const initialSystemPrompt = buildPromptWithSummary(contextState.rollingSummary);

      // 2. Hybrid compaction within active segment (mask -> rolling_summary)
      const compactionStart = Date.now();
      const compactionPlan = await runSchedulerHybridCompaction({
        compactedBeforeSeq: contextState.compactedBeforeSeq,
        contextWindow: resolvedModel.model.contextWindow,
        entries: segmentEntries,
        maskedBeforeSeq: contextState.maskedBeforeSeq,
        rollingSummary: contextState.rollingSummary,
        summarize: (existingSummary, transcript) =>
          this.summarizeCompactedSegment(
            resolvedModel.model,
            resolvedModel.streamFn,
            existingSummary,
            transcript,
          ),
        systemPromptChars: initialSystemPrompt.length,
      });
      compactionMode = compactionPlan.compactionMode;
      estimatedPromptTokens = compactionPlan.estimatedPromptTokens;

      if (compactionMode !== SchedulerTraceCompactionMode.NONE) {
        this.scheduler.updateContextState({
          compactedBeforeSeq: compactionPlan.nextCompactedBeforeSeq,
          maskedBeforeSeq: compactionPlan.nextMaskedBeforeSeq,
          rollingSummary: compactionPlan.nextRollingSummary,
          updatedAt: Date.now(),
        });
        recordStep(
          SchedulerTraceStepKind.COMPACTION,
          `Hybrid 上下文压缩 (${compactionMode})`,
          compactionStart,
          SchedulerTraceStepStatus.OK,
          {
            compactedBeforeSeq: compactionPlan.nextCompactedBeforeSeq,
            maskedBeforeSeq: compactionPlan.nextMaskedBeforeSeq,
            mode: compactionMode,
          },
        );
      }

      const systemPrompt =
        compactionPlan.nextRollingSummary === contextState.rollingSummary
          ? initialSystemPrompt
          : buildPromptWithSummary(compactionPlan.nextRollingSummary);

      // 3. Create Scheduler Agent with restricted toolset
      const tools = this.createSchedulerTools({
        activeTurn,
        dispatchedTasks,
        onDidSplitContext: () => {
          didSplitContext = true;
        },
        recordStep,
      });

      const agent = createAgent({
        messages: compactionPlan.messages,
        model: resolvedModel.model,
        sessionId: `scheduler:${segmentId}`,
        streamFn: resolvedModel.streamFn,
        systemPrompt,
        tools,
      });
      activeTurn.agent = agent;

      const unsubscribe = agent.subscribe((event) => {
        if (event.type === "tool_execution_start") {
          activeTurn.inToolExecution = true;
        } else if (event.type === "turn_end" || event.type === "agent_end") {
          activeTurn.inToolExecution = false;
        }
      });

      const baseMessageCount = compactionPlan.messages.length;
      const batchPrompt = this.formatUserBatchPrompt(batch);
      const modelStart = Date.now();
      try {
        await agent.prompt(batchPrompt);
        while (agent.hasQueuedMessages()) {
          await agent.continue();
        }
      } finally {
        unsubscribe();
        activeTurn.inToolExecution = false;
      }

      const newMessages = agent.state.messages.slice(baseMessageCount);
      usage = sumAssistantUsage(newMessages);
      recordStep(
        SchedulerTraceStepKind.MODEL_CALL,
        `调度模型调用 (${modelId})`,
        modelStart,
        SchedulerTraceStepStatus.OK,
        {
          newMessageCount: newMessages.length,
          totalTokens: usage.totalTokens,
        },
      );

      // 4. Persist segment messages into the segment active at turn start (unless split created a fresh segment)
      const currentContextState = this.scheduler.getContextState();
      const targetSegmentId = didSplitContext ? currentContextState.activeSegmentId : segmentId;
      let seqCursor = this.scheduler.getLatestSeq();
      if (!didSplitContext && newMessages.length > 0) {
        await this.segmentStore.appendMessages(
          targetSegmentId,
          newMessages.map((msg) => {
            seqCursor += 1;
            return {
              id: randomUUID(),
              kind: SchedulerSegmentEntryKind.MESSAGE,
              message: msg,
              seq: seqCursor,
              timestamp: Date.now(),
            };
          }),
        );
      }

      // 5. Persist natural IM reply with interleaving guard (reply_to_message_id)
      const replyStart = Date.now();
      const replyText = extractFinalAssistantText(newMessages) || "已处理。";
      const latestSeqNow = this.scheduler.getLatestSeq();
      const needsReplyAnchor =
        activeTurn.latestUserMessageId.length > 0 && latestSeqNow > activeTurn.latestUserMessageSeq;
      const mentionedTaskIds = [...new Set(dispatchedTasks.map((item) => item.taskId))];

      const replyMessage = this.scheduler.appendMessage({
        mentionedTaskIds,
        ...(needsReplyAnchor ? { replyToMessageId: activeTurn.latestUserMessageId } : {}),
        role: SchedulerMessageRole.ASSISTANT,
        segmentId: targetSegmentId,
        text: replyText,
        traceTurnId: turnId,
      }).message;

      replyMessageIds.push(replyMessage.id);
      this.broker.publish(
        TaskCenterEventType.IM_MESSAGE_CREATED,
        replyMessage,
        replyMessage.createdAt,
      );
      recordStep(
        SchedulerTraceStepKind.IM_REPLY,
        "发送调度回复气泡",
        replyStart,
        SchedulerTraceStepStatus.OK,
        {
          anchoredToUserMessage: needsReplyAnchor,
          imMessageId: replyMessage.id,
        },
      );

      this.scheduler.markInboxProcessed(
        activeTurn.claimedInboxIds,
        SchedulerInboxStatus.DONE,
        Date.now(),
        turnId,
      );

      await this.persistTurnTrace({
        batch,
        compactTaskCount,
        compactionMode,
        didSplitContext,
        dispatchedTasks,
        ...(estimatedPromptTokens === undefined ? {} : { estimatedPromptTokens }),
        loadedMemorySources,
        localDate,
        modelId,
        providerId,
        replyMessageIds,
        segmentId,
        startedAt,
        status: SchedulerTraceStatus.COMPLETED,
        steeredInputs: activeTurn.steeredInputs,
        steps,
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        turnId,
        usage,
        workspaceCount,
      });
    } catch (error: unknown) {
      this.onError(error, { phase: "execute_user_batch_turn", turnId });
      const safeError = sanitizeSchedulerTraceText(
        error instanceof Error ? error.message : String(error),
        400,
      );

      this.scheduler.markInboxProcessed(
        activeTurn.claimedInboxIds,
        SchedulerInboxStatus.FAILED,
        Date.now(),
        turnId,
      );

      const errorReply = this.scheduler.appendMessage({
        ...(activeTurn.latestUserMessageId.length > 0
          ? { replyToMessageId: activeTurn.latestUserMessageId }
          : {}),
        role: SchedulerMessageRole.ASSISTANT,
        segmentId,
        text: `调度模型本轮响应失败：${safeError}。你可以直接再发一次消息重试。`,
        traceTurnId: turnId,
      }).message;
      replyMessageIds.push(errorReply.id);
      this.broker.publish(TaskCenterEventType.IM_MESSAGE_CREATED, errorReply, errorReply.createdAt);

      await this.persistTurnTrace({
        batch,
        compactTaskCount,
        compactionMode,
        didSplitContext,
        dispatchedTasks,
        error: { code: "SCHEDULER_TURN_FAILED", message: safeError },
        ...(estimatedPromptTokens === undefined ? {} : { estimatedPromptTokens }),
        loadedMemorySources,
        localDate,
        modelId,
        providerId,
        replyMessageIds,
        segmentId,
        startedAt,
        status: SchedulerTraceStatus.FAILED,
        steeredInputs: activeTurn.steeredInputs,
        steps,
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        turnId,
        usage,
        workspaceCount,
      });
    } finally {
      this.activeTurn = null;
      const latestContextState = this.scheduler.getContextState();
      this.broker.publish(
        TaskCenterEventType.SCHEDULER_STATE_CHANGED,
        {
          activeSegmentId: latestContextState.activeSegmentId,
          isTyping: false,
          latestSeq: this.scheduler.getLatestSeq(),
        },
        Date.now(),
      );
    }
  }

  private async loadSegmentMemorySnapshot(
    segmentId: string,
  ): Promise<SchedulerMemoryPromptSnapshot> {
    if (this.cachedMemorySnapshot?.segmentId === segmentId) {
      return this.cachedMemorySnapshot.snapshot;
    }
    const snapshot = await this.memory.loadPromptSnapshot();
    this.cachedMemorySnapshot = { segmentId, snapshot };
    return snapshot;
  }

  private async summarizeCompactedSegment(
    model: Model<Api>,
    streamFn: StreamFn,
    existingSummary: string,
    transcript: string,
  ): Promise<string> {
    const prompt = [
      "## 已有滚动摘要",
      existingSummary.trim() || "(无)",
      "",
      "## 待归档历史记录",
      transcript || "(无)",
    ].join("\n");
    const agent = createAgent({
      messages: [],
      model,
      sessionId: `scheduler-compactor:${randomUUID()}`,
      streamFn,
      systemPrompt: SCHEDULER_COMPACTION_SUMMARY_PROMPT,
      tools: [],
    });
    await agent.prompt(prompt);
    const result = extractFinalAssistantText(agent.state.messages);
    return result || existingSummary;
  }

  private formatSingleUserPromptLine(
    imMessageId: string,
    text: string,
    mentionedTaskIds: readonly string[],
    replyToMessageId: string | null,
  ): string {
    const meta: string[] = [`msgId=${imMessageId}`];
    if (mentionedTaskIds.length > 0) {
      meta.push(`@tasks=[${mentionedTaskIds.join(", ")}]`);
    }
    if (replyToMessageId) {
      const target = this.scheduler.findMessageById(replyToMessageId);
      if (target) {
        const refTask = target.cardRefId ? `, refTask=${target.cardRefId}` : "";
        meta.push(
          `replyTo=${replyToMessageId}${refTask} ("${sanitizeSchedulerTraceText(target.text, 120)}")`,
        );
      }
    }
    return `[${meta.join(" | ")}]\n${text}`;
  }

  private formatUserBatchPrompt(batch: readonly SchedulerInboxRecord[]): string {
    if (batch.length === 1) {
      const only = batch[0];
      if (!only) return "";
      const text = typeof only.payload.text === "string" ? only.payload.text : "";
      const mentioned = Array.isArray(only.payload.mentionedTaskIds)
        ? only.payload.mentionedTaskIds.filter((item): item is string => typeof item === "string")
        : [];
      const replyTo =
        typeof only.payload.replyToMessageId === "string" ? only.payload.replyToMessageId : null;
      return this.formatSingleUserPromptLine(only.imMessageId ?? only.id, text, mentioned, replyTo);
    }
    return batch
      .map((item) => {
        const text = typeof item.payload.text === "string" ? item.payload.text : "";
        const mentioned = Array.isArray(item.payload.mentionedTaskIds)
          ? item.payload.mentionedTaskIds.filter((v): v is string => typeof v === "string")
          : [];
        const replyTo =
          typeof item.payload.replyToMessageId === "string" ? item.payload.replyToMessageId : null;
        return this.formatSingleUserPromptLine(
          item.imMessageId ?? item.id,
          text,
          mentioned,
          replyTo,
        );
      })
      .join("\n\n");
  }

  private createSchedulerTools(context: {
    activeTurn: ActiveSchedulerTurn;
    dispatchedTasks: Array<{
      action: string;
      sessionId?: string;
      taskId: string;
      taskTitle?: string;
    }>;
    onDidSplitContext: () => void;
    recordStep: (
      kind: SchedulerTraceStepKind,
      label: string,
      stepStart: number,
      status?: SchedulerTraceStepStatus,
      detail?: Record<string, unknown>,
    ) => void;
  }): readonly AgentTool[] {
    let splitUsedThisTurn = false;

    const wrapTool = <TParams>(
      name: string,
      label: string,
      description: string,
      parameters: unknown,
      handler: (input: TParams) => Promise<unknown>,
    ) => ({
      description,
      label,
      name,
      parameters,
      execute: async (_toolCallId: string, input: TParams) => {
        const start = Date.now();
        try {
          const result = await handler(input);
          context.recordStep(
            SchedulerTraceStepKind.TOOL_CALL,
            name,
            start,
            SchedulerTraceStepStatus.OK,
            {
              argsSummary: sanitizeSchedulerTraceText(JSON.stringify(input ?? {}), 400),
              isError: false,
              resultSummary: sanitizeSchedulerTraceText(JSON.stringify(result), 400),
              toolName: name,
            },
          );
          return asToolResult(result);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          context.recordStep(
            SchedulerTraceStepKind.TOOL_CALL,
            name,
            start,
            SchedulerTraceStepStatus.ERROR,
            {
              argsSummary: sanitizeSchedulerTraceText(JSON.stringify(input ?? {}), 400),
              error: sanitizeSchedulerTraceText(message, 400),
              isError: true,
              toolName: name,
            },
          );
          throw error;
        }
      },
    });

    return [
      wrapTool(
        "list_workspaces",
        "List workspaces",
        "列出所有可用的项目 Workspace（id 与名称）。",
        Type.Object({}),
        async () => ({
          workspaces: this.workspaces.list().map((ws) => ({
            id: ws.id,
            name: formatWorkspaceName(ws),
          })),
        }),
      ),
      wrapTool<ListSessionsInput>(
        "list_sessions",
        "List sessions",
        "列出所有普通与任务会话（含尚未关联 Task 的独立会话），可按 workspaceId 或 unlinkedOnly 筛选。",
        ListSessionsParams,
        async (input) => {
          const allSessions = this.sessions.list(false);
          const linksBySessionId = new Map<string, string>();
          for (const task of this.boardTasks.list({ includeArchived: true })) {
            for (const link of this.taskSessions.listByTaskId(task.id)) {
              linksBySessionId.set(link.sessionId, link.taskId);
            }
          }
          const filtered = allSessions
            .filter((session) =>
              input.workspaceId ? session.workspaceId === input.workspaceId : true,
            )
            .filter((session) => (input.unlinkedOnly ? !linksBySessionId.has(session.id) : true))
            .slice(0, input.limit ?? 30);
          return {
            sessions: filtered.map((session) => ({
              id: session.id,
              taskId: linksBySessionId.get(session.id) ?? null,
              title: session.title,
              updatedAt: session.updatedAt,
              workspaceId: session.workspaceId,
            })),
          };
        },
      ),
      wrapTool<SearchTasksInput>(
        "search_tasks",
        "Search tasks",
        "按关键词、状态、Workspace 或是否包含已归档检索任务（最多 20 条）。",
        SearchTasksParams,
        async (input) => {
          const tasks: readonly BoardTaskView[] = await this.boardTaskService.list({
            ...(input.includeArchived === undefined
              ? {}
              : { includeArchived: input.includeArchived }),
            ...(input.query === undefined ? {} : { q: input.query }),
            ...(input.status === undefined ? {} : { status: input.status as BoardTaskStatus }),
            ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
          });
          return {
            tasks: tasks.slice(0, input.limit ?? 20).map((task) => ({
              attentionKind: task.attentionKind,
              id: task.id,
              sessionCount: task.sessions.length,
              status: task.status,
              summary: task.summary,
              title: task.title,
            })),
          };
        },
      ),
      wrapTool<GetTaskDetailInput>(
        "get_task_detail",
        "Get task detail",
        "读取指定 Task 的目标、状态、关联 Session 摘要、待处理项与队列。",
        GetTaskDetailParams,
        async (input) => {
          const detail: BoardTaskDetailView = await this.boardTaskService.get(input.taskId);
          return {
            approvalPolicy: detail.approvalPolicy,
            attentionKind: detail.attentionKind,
            attentionReason: detail.attentionReason,
            id: detail.id,
            objective: detail.objective,
            pendingApprovalCount: detail.pendingApprovalCount,
            pendingInputCount: detail.pendingInputCount,
            queueCount: detail.queueCount,
            sessions: detail.sessions.map((session) => ({
              executionStatus: session.executionStatus,
              roleLabel: session.roleLabel,
              sessionId: session.sessionId,
              summary: session.summary,
              workspaceName: session.workspaceName,
            })),
            status: detail.status,
            summary: detail.summary,
            title: detail.title,
          };
        },
      ),
      wrapTool<ReadSessionRecentMessagesInput>(
        "read_session_recent_messages",
        "Read session recent messages",
        "读取指定 Session 最近若干条对话摘要（默认 10 条、上限 30 条，不含思考链）。",
        ReadSessionRecentMessagesParams,
        async (input) => {
          const snapshot = await this.eventStore.load(input.sessionId);
          const activeEvents = selectActiveSessionEvents(snapshot.events);
          const messages = activeEvents
            .map(extractCompactSessionMessage)
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .slice(-(input.limit ?? 10));
          return { messages, sessionId: input.sessionId };
        },
      ),
      wrapTool<CreateTaskToolInput>(
        "create_task",
        "Create task",
        "新建一个 Task 并立即异步交给专属 Task Worker 执行（不阻塞等待执行完成）。默认使用 full_access 完全访问权限，除非用户明确要求降低权限，否则不要传 approvalPolicy。可选关联已有无主 Session。",
        CreateTaskParams,
        async (input) => {
          const created = await this.boardTaskService.createTask({
            approvalPolicy: input.approvalPolicy ?? ApprovalPolicy.FULL_ACCESS,
            objective: input.objective?.trim() || input.instruction,
            ...(input.workspaceId === undefined ? {} : { primaryWorkspaceId: input.workspaceId }),
            title: input.title,
          });
          if (input.existingSessionId !== undefined) {
            await this.boardTaskService.attachSession({
              ...(input.roleLabel === undefined ? {} : { roleLabel: input.roleLabel }),
              sessionId: input.existingSessionId,
              taskId: created.id,
            });
          }
          // 异步交由并发 TaskWorker 执行，调度 Agent 立刻返回不等待！
          void this.taskWorkers
            .dispatchTaskObjective({
              instruction: input.instruction,
              originImMessageId: context.activeTurn.latestUserMessageId || null,
              taskId: created.id,
            })
            .catch((error: unknown) => {
              this.onError(error, {
                phase: "create_task_worker_dispatch",
                turnId: context.activeTurn.turnId,
              });
            });
          context.dispatchedTasks.push({
            action: "create_task",
            ...(input.existingSessionId === undefined
              ? {}
              : { sessionId: input.existingSessionId }),
            taskId: created.id,
            taskTitle: created.title,
          });
          return {
            dispatchedToWorker: true,
            taskId: created.id,
            title: created.title,
          };
        },
      ),
      wrapTool<SendToTaskWorkerInput>(
        "send_to_task_worker",
        "Send to task worker",
        "向既有 Task 的专属 Task Worker 发送追加或纠偏指令（mode='steer' 可立即中断 Worker 当前等待并转向，立刻返回不阻塞）。",
        SendToTaskWorkerParams,
        async (input) => {
          const task = this.boardTasks.find(input.taskId);
          if (!task || task.archivedAt !== null) {
            throw new Error(`任务 ${input.taskId} 不存在或已归档`);
          }
          const mode = input.mode ?? "steer";
          const promise =
            mode === "steer"
              ? this.taskWorkers.steerTask(
                  task.id,
                  input.instruction,
                  context.activeTurn.latestUserMessageId || null,
                )
              : this.taskWorkers.dispatchTaskObjective({
                  instruction: input.instruction,
                  originImMessageId: context.activeTurn.latestUserMessageId || null,
                  taskId: task.id,
                });
          void promise.catch((error: unknown) => {
            this.onError(error, {
              phase: "send_to_task_worker",
              turnId: context.activeTurn.turnId,
            });
          });
          context.dispatchedTasks.push({
            action: `send_to_task_worker:${mode}`,
            taskId: task.id,
            taskTitle: task.title,
          });
          return { accepted: true, mode, taskId: task.id, title: task.title };
        },
      ),
      wrapTool<AttachSessionToTaskInput>(
        "attach_session_to_task",
        "Attach session to task",
        "将已有且未归属任何 Task 的普通 Session 关联到指定 Task（不覆写原会话的审批策略）。",
        AttachSessionToTaskParams,
        async (input) => {
          await this.boardTaskService.attachSession({
            ...(input.readOnlyHint === undefined ? {} : { isReadOnlyHint: input.readOnlyHint }),
            ...(input.roleLabel === undefined ? {} : { roleLabel: input.roleLabel }),
            sessionId: input.sessionId,
            taskId: input.taskId,
          });
          return { ok: true, sessionId: input.sessionId, taskId: input.taskId };
        },
      ),
      wrapTool<UpdateTaskMetaInput>(
        "update_task_meta",
        "Update task meta",
        "更新 Task 的标题、目标、审批档位、确认完成状态或归档状态。",
        UpdateTaskMetaParams,
        async (input) => {
          const updated = await this.boardTaskService.update(input.taskId, {
            ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
            ...(input.archived === undefined ? {} : { archived: input.archived }),
            ...(input.objective === undefined ? {} : { objective: input.objective }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.title === undefined ? {} : { title: input.title }),
          });
          if (input.status === BoardTaskStatus.COMPLETED || input.archived === true) {
            this.resolveTaskActionCards(
              input.taskId,
              input.status === BoardTaskStatus.COMPLETED ? "completed" : "archived",
            );
          }
          return { status: updated.status, taskId: updated.id, title: updated.title };
        },
      ),
      wrapTool<StopTaskToolInput>(
        "stop_task",
        "Stop task",
        "停止指定 Task 的 Worker 及旗下所有正在运行的会话（可选同时取消排队）。",
        StopTaskParams,
        async (input) => {
          await this.boardTaskService.stop(input.taskId, {
            ...(input.cancelQueued === undefined ? {} : { cancelQueued: input.cancelQueued }),
          });
          context.dispatchedTasks.push({ action: "stop_task", taskId: input.taskId });
          return { ok: true, taskId: input.taskId };
        },
      ),
      wrapTool<StopSessionToolInput>(
        "stop_session",
        "Stop session",
        "中止指定会话正在运行的 Run。",
        StopSessionParams,
        async (input) => ({
          sessionId: input.sessionId,
          stopped: this.stopSessionById(input.sessionId),
        }),
      ),
      wrapTool<ReadMemoryInput>(
        "read_scheduler_memory",
        "Read scheduler memory",
        "读取调度助理长期记忆文件（SOUL.md、memory/user-profile.md、memory/_index.md、memory/<topic>.md、memory/journal/YYYY-MM-DD.md）正文与 SHA-256 revision。",
        ReadMemoryParams,
        async (input) => this.memory.readFile(input.sourceId),
      ),
      wrapTool<WriteMemoryInput>(
        "write_scheduler_memory",
        "Write scheduler memory",
        "携带 expectedRevision 原子写入/更新调度长期记忆文件（新建传 null，更新传 64 位 SHA-256 hex）。",
        WriteMemoryParams,
        async (input) => this.memory.writeFile(input),
      ),
      wrapTool<DeleteMemoryInput>(
        "delete_scheduler_memory",
        "Delete scheduler memory",
        "携带 expectedRevision 删除过期主题记忆或日志（禁止删除 SOUL.md / user-profile.md / _index.md）。",
        DeleteMemoryParams,
        async (input) => {
          await this.memory.deleteFile(input);
          return { deleted: true, sourceId: input.sourceId };
        },
      ),
      wrapTool<SplitContextInput>(
        "split_scheduler_context",
        "Split scheduler context",
        "无感切分调度模型上下文分段、清空旧段上下文并重载最新记忆文件（每轮至多 1 次，不中断用户 IM 展示流）。",
        SplitContextParams,
        async (input) => {
          if (splitUsedThisTurn) {
            return { ok: false, reason: "本轮已执行过上下文切段" };
          }
          splitUsedThisTurn = true;
          const newSegmentId = `seg-${randomUUID().slice(0, 12)}`;
          const nextState = this.scheduler.splitContextSegment(newSegmentId, Date.now());
          this.cachedMemorySnapshot = null;
          context.onDidSplitContext();
          return {
            activeSegmentId: nextState.activeSegmentId,
            ok: true,
            reason: input.reason,
          };
        },
      ),
    ] as unknown as AgentTool[];
  }

  private async appendSilentNotice(
    source: string,
    taskId: string,
    imMessageId: string,
    summary: string,
    text: string,
    timestamp: number,
  ): Promise<void> {
    const activeSegmentId = this.scheduler.getContextState().activeSegmentId;
    await this.segmentStore
      .appendNotice(activeSegmentId, {
        imMessageId,
        source,
        summary,
        taskId,
        text,
        timestamp,
      })
      .catch((error: unknown) => {
        this.onError(error, { phase: "append_silent_notice" });
      });
  }

  private async persistTurnTrace(input: {
    batch: readonly SchedulerInboxRecord[];
    compactTaskCount: number;
    compactionMode: SchedulerTraceCompactionMode;
    didSplitContext: boolean;
    dispatchedTasks: readonly {
      action: string;
      sessionId?: string;
      taskId: string;
      taskTitle?: string;
    }[];
    error?: { code?: string; message: string };
    estimatedPromptTokens?: number;
    loadedMemorySources: readonly string[];
    localDate: string;
    modelId: string;
    providerId: string;
    replyMessageIds: readonly string[];
    segmentId: string;
    startedAt: number;
    status: SchedulerTraceStatus;
    steeredInputs: readonly { imMessageId: string; inboxId: string; text: string }[];
    steps: readonly SchedulerTraceStep[];
    thinkingLevel?: string;
    turnId: string;
    usage: SchedulerTraceUsage;
    workspaceCount: number;
  }): Promise<void> {
    const endedAt = Date.now();
    const traceTurn: SchedulerTraceTurn = {
      contextSnapshot: {
        compactTaskCount: input.compactTaskCount,
        compaction: input.compactionMode,
        didSplitContext: input.didSplitContext,
        ...(input.estimatedPromptTokens === undefined
          ? {}
          : { estimatedPromptTokens: input.estimatedPromptTokens }),
        loadedMemorySources: [...input.loadedMemorySources],
        workspaceCount: input.workspaceCount,
      },
      dispatchedTasks: [...input.dispatchedTasks],
      durationMs: Math.max(0, endedAt - input.startedAt),
      endedAt,
      ...(input.error === undefined ? {} : { error: input.error }),
      inputs: [
        ...input.batch.map((item) => ({
          ...(item.imMessageId === null ? {} : { imMessageId: item.imMessageId }),
          inboxId: item.id,
          kind: SchedulerTraceInputKind.USER_MESSAGE,
          summary: typeof item.payload.text === "string" ? item.payload.text : "",
        })),
        ...input.steeredInputs.map((steered) => ({
          imMessageId: steered.imMessageId,
          inboxId: steered.inboxId,
          kind: SchedulerTraceInputKind.USER_MESSAGE,
          summary: steered.text,
        })),
      ],
      localDate: input.localDate,
      modelId: input.modelId,
      providerId: input.providerId,
      replyMessageIds: [...input.replyMessageIds],
      segmentId: input.segmentId,
      startedAt: input.startedAt,
      status: input.status,
      steps: [...input.steps],
      ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
      turnId: input.turnId,
      usage: input.usage,
    };

    await this.traces.appendTurn(traceTurn).catch((error: unknown) => {
      this.onError(error, { phase: "persist_trace", turnId: input.turnId });
    });
  }
}
