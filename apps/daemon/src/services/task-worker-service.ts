import { basename } from "node:path";
import {
  type Agent,
  type AgentMessage,
  type AgentTool,
  createAgent,
  type HarnessEvent,
  HarnessEventType,
  type RunUserInput,
  type SessionId,
  type StreamFn,
} from "@pi-harness/agent-runtime";
import type { ApprovalPolicyValue } from "@pi-harness/policy";
import type { Api, Model } from "@pi-harness/providers";
import { type Static, Type } from "typebox";
import { buildTaskWorkerSystemPrompt } from "../prompts/scheduler/task-worker-prompt.js";
import {
  BoardTaskStatus,
  DispatchDeliveryMode,
  DispatchQueueStatus,
  DispatchSource,
  SchedulerCardKind,
  SchedulerCardStatus,
  SchedulerMessageRole,
  TaskAttentionKind,
  TaskCenterEventType,
  TaskSessionExecutionStatus,
  TaskSessionSummarySource,
} from "../schemas/board-task.js";
import {
  TaskRunTerminalStatus,
  type TaskSessionRunResult,
  TaskWorkerReportOutcome,
} from "../schemas/task-worker.js";
import type { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import type { BoardTaskRepository } from "../storage/board-task-repository.js";
import type {
  AppSettingRepository,
  SessionRecord,
  SessionRepository,
  WorkspaceRecord,
  WorkspaceRepository,
} from "../storage/database.js";
import type { DispatchQueueRepository } from "../storage/dispatch-queue-repository.js";
import type {
  SchedulerMessageRecord,
  SchedulerRepository,
} from "../storage/scheduler-repository.js";
import type { SchedulerSegmentStore } from "../storage/scheduler-segment-store.js";
import type { SessionEventStore } from "../storage/session-event-store.js";
import type {
  TaskSessionRecord,
  TaskSessionRepository,
} from "../storage/task-session-repository.js";
import type { TaskWorkerStore } from "../storage/task-worker-store.js";
import { SCHEDULER_SOUL_SOURCE_ID } from "../utils/scheduler-memory.js";
import { sanitizeSchedulerTraceText } from "../utils/scheduler-trace.js";
import {
  aggregateBoardTaskSummary,
  buildSessionRuleSummary,
  extractTaskRunResultFromEvents,
} from "../utils/task-run-result.js";
import type { BoardTaskView } from "./board-task-service.js";
import type { HumanInteractionService } from "./human-interaction-service.js";
import type { SchedulerMemoryService } from "./scheduler-memory-service.js";

const DEFAULT_WAIT_TIMEOUT_MS = 30 * 60_000;
const MAX_NOTICE_LENGTH = 2_000;
const MAX_SUMMARY_LENGTH = 600;
const RESULT_EVENT_TYPES: ReadonlySet<string> = new Set([
  HarnessEventType.MESSAGE_COMPLETED,
  HarnessEventType.FILE_CHANGED,
]);

export interface TaskWorkerResolvedModel {
  model: Model<Api>;
  streamFn: StreamFn;
}

export interface TaskWorkerSessionOperations {
  createSession(input: {
    approvalPolicy?: ApprovalPolicyValue | null;
    title?: string;
    workspaceId: string;
  }): Promise<SessionRecord>;
  deliverToSession(input: {
    deliveryMode?: DispatchDeliveryMode;
    input: RunUserInput;
    originImMessageId?: string | null;
    sessionId: SessionId;
    source: DispatchSource;
  }): Promise<{ queued: boolean; runId?: string }>;
  isSessionActive(sessionId: SessionId): boolean;
  stopSession(sessionId: SessionId): boolean;
}

export interface TaskWorkerTaskSync {
  attachSession(input: {
    isReadOnlyHint?: boolean;
    roleLabel?: string | null;
    sessionId: string;
    taskId: string;
  }): Promise<unknown>;
  loadTaskView(taskId: string): Promise<BoardTaskView | null>;
  syncTaskSlot(taskId: string, options?: { allowAcquire?: boolean }): void;
}

export interface DispatchTaskWorkerInput {
  instruction: string;
  originImMessageId?: string | null;
  taskId: string;
}

export interface TaskWorkerReportHighlight {
  changedFileCount?: number;
  roleLabel?: string;
  sessionId: string;
  status: string;
}

export interface CommitTaskWorkerReportInput {
  notice: string;
  outcome: TaskWorkerReportOutcome;
  sessionHighlights?: readonly TaskWorkerReportHighlight[];
  summary: string;
}

export type CommitTaskWorkerReportResult =
  | {
      imMessage: SchedulerMessageRecord;
      ok: true;
    }
  | {
      ok: false;
      reason: string;
      superseded?: boolean;
    };

interface ActiveTaskWorker {
  abortController: AbortController;
  agent: Agent | null;
  didReportResult: boolean;
  generation: number;
  originImMessageId: string | null;
  pendingInstructions: string[];
  promise: Promise<void>;
  providerId: string | null;
  taskId: string;
  waitCancelers: Set<(reason: string) => void>;
}

const SpawnTaskSessionParams = Type.Object({
  prompt: Type.String({ maxLength: 8_000, minLength: 1 }),
  readOnlyHint: Type.Optional(Type.Boolean()),
  roleLabel: Type.Optional(Type.String({ maxLength: 80 })),
  title: Type.Optional(Type.String({ maxLength: 120 })),
  workspaceId: Type.String({ maxLength: 120, minLength: 1 }),
});
type SpawnTaskSessionInput = Static<typeof SpawnTaskSessionParams>;

const DispatchToSessionParams = Type.Object({
  deliveryMode: Type.Optional(
    Type.Union([
      Type.Literal(DispatchDeliveryMode.FOLLOW_UP),
      Type.Literal(DispatchDeliveryMode.STEER),
    ]),
  ),
  prompt: Type.String({ maxLength: 8_000, minLength: 1 }),
  sessionId: Type.String({ maxLength: 120, minLength: 1 }),
});
type DispatchToSessionInput = Static<typeof DispatchToSessionParams>;

const WaitTaskSessionsParams = Type.Object({
  returnOn: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("any")])),
  sessionIds: Type.Optional(
    Type.Array(Type.String({ maxLength: 120, minLength: 1 }), { minItems: 1 }),
  ),
});
type WaitTaskSessionsInput = Static<typeof WaitTaskSessionsParams>;

const ReadSessionResultParams = Type.Object({
  sessionId: Type.String({ maxLength: 120, minLength: 1 }),
});
type ReadSessionResultInput = Static<typeof ReadSessionResultParams>;

const ReportTaskResultParams = Type.Object({
  notice: Type.String({ maxLength: MAX_NOTICE_LENGTH, minLength: 1 }),
  outcome: Type.Union([
    Type.Literal(TaskWorkerReportOutcome.READY),
    Type.Literal(TaskWorkerReportOutcome.BLOCKED),
    Type.Literal(TaskWorkerReportOutcome.FAILED),
    Type.Literal(TaskWorkerReportOutcome.NEEDS_INPUT),
  ]),
  sessionHighlights: Type.Optional(
    Type.Array(
      Type.Object({
        changedFileCount: Type.Optional(Type.Integer({ minimum: 0 })),
        roleLabel: Type.Optional(Type.String({ maxLength: 80 })),
        sessionId: Type.String({ maxLength: 120, minLength: 1 }),
        status: Type.String({ maxLength: 40, minLength: 1 }),
      }),
      { maxItems: 20 },
    ),
  ),
  summary: Type.String({ maxLength: MAX_SUMMARY_LENGTH, minLength: 1 }),
});
type ReportTaskResultToolInput = Static<typeof ReportTaskResultParams>;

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

function extractWorkerFinalAssistantText(messages: readonly AgentMessage[]): string {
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

/**
 * 第 2 层并发 Task Worker 池（按 Task 隔离上下文）：
 * - 每个活跃 Task 独立在 <schedulerRoot>/workers/<taskId>.jsonl 持久化协调历史，不污染普通会话列表；
 * - 负责附身普通 Session 派发可见消息、等待旗下 1~N 个 Session 停下、收集去思考链纯文本结果；
 * - 终态直接原子写入独立 scheduler_messages 气泡与卡片发给用户，并向调度 Agent 当前分段写入静默 notice（不唤醒调度模型）。
 */
export class TaskWorkerService {
  private readonly activeWorkers = new Map<string, ActiveTaskWorker>();
  private readonly generationByTaskId = new Map<string, number>();
  private readonly sessionWaitersByTaskId = new Map<string, Set<() => void>>();
  private readonly inFlightExtractionsBySession = new Map<string, Promise<unknown>>();
  private isClosed = false;

  public constructor(
    private readonly boardTasks: BoardTaskRepository,
    private readonly taskSessions: TaskSessionRepository,
    private readonly dispatchQueue: DispatchQueueRepository,
    private readonly sessions: SessionRepository,
    private readonly workspaces: WorkspaceRepository,
    private readonly appSettings: AppSettingRepository,
    private readonly scheduler: SchedulerRepository,
    private readonly segmentStore: SchedulerSegmentStore,
    private readonly workerStore: TaskWorkerStore,
    private readonly memory: Pick<SchedulerMemoryService, "readFile">,
    private readonly eventStore: Pick<SessionEventStore, "loadRunEvents">,
    private readonly interactions: Pick<
      HumanInteractionService,
      "listPendingApprovals" | "listPendingInputs"
    >,
    private readonly broker: TaskCenterEventBroker,
    private readonly sessionOps: TaskWorkerSessionOperations,
    private readonly taskSync: TaskWorkerTaskSync,
    private readonly resolveModel: () => Promise<TaskWorkerResolvedModel>,
    private readonly onError: (error: unknown, context: { taskId: string }) => void = () =>
      undefined,
    private readonly waitTimeoutMs: number = DEFAULT_WAIT_TIMEOUT_MS,
  ) {}

  public isWorkerActive(taskId: string): boolean {
    return this.activeWorkers.has(taskId);
  }

  public isProviderActive(providerId: string): boolean {
    for (const active of this.activeWorkers.values()) {
      if (active.providerId === providerId) return true;
    }
    return false;
  }

  public listActiveWorkerTaskIds(): readonly string[] {
    return [...this.activeWorkers.keys()];
  }

  /** 在 SessionService.onRunSettled 且槽位调度器推进队列后调用，唤醒等待中的 TaskWorker。 */
  public onSessionRunSettled(sessionId: string): void {
    const link = this.taskSessions.findBySessionId(sessionId);
    if (!link) return;
    this.notifySessionWaiters(link.taskId);
  }

  /**
   * 监听普通 Session 终态（phase === "after"）：
   * 1. 提取该 runId 过滤掉 thinking / toolCall 的纯文本最终结果与文件变更；
   * 2. 无论谁发起的 Run，均即时刷新 task_sessions.lastRunResult / summary 与 board_tasks.summary；
   * 3. 唤醒正在 wait_task_sessions 中等待该 Session 的 TaskWorker。
   */
  public handleSessionRunTerminalEvent(event: HarnessEvent): Promise<TaskSessionRunResult | null> {
    if (
      event.runId === undefined ||
      (event.type !== HarnessEventType.RUN_COMPLETED &&
        event.type !== HarnessEventType.RUN_FAILED &&
        event.type !== HarnessEventType.RUN_ABORTED)
    ) {
      return Promise.resolve(null);
    }

    const previous = this.inFlightExtractionsBySession.get(event.sessionId) ?? Promise.resolve();
    const extraction = previous
      .catch(() => undefined)
      .then(() => this.extractAndStoreRunResult(event));
    this.inFlightExtractionsBySession.set(event.sessionId, extraction);
    void extraction.finally(() => {
      if (this.inFlightExtractionsBySession.get(event.sessionId) === extraction) {
        this.inFlightExtractionsBySession.delete(event.sessionId);
      }
    });
    return extraction;
  }

  private async extractAndStoreRunResult(
    event: HarnessEvent,
  ): Promise<TaskSessionRunResult | null> {
    if (event.runId === undefined) return null;

    const link =
      this.taskSessions.findBySessionId(event.sessionId) ??
      this.taskSessions.findByRunId(event.runId);
    if (!link) return null;

    const eventsByRunId = await this.eventStore.loadRunEvents(
      event.sessionId,
      new Set([event.runId]),
      RESULT_EVENT_TYPES,
    );
    const runEvents = eventsByRunId.get(event.runId) ?? [];
    const result = extractTaskRunResultFromEvents(runEvents, event.runId, event);
    const ruleSummary = buildSessionRuleSummary(result);
    const workerActive = this.isWorkerActive(link.taskId);

    this.taskSessions.update(link.sessionId, {
      lastRunResult: result,
      latestRunId: event.runId,
      pendingWorkerReview: workerActive,
      summary: ruleSummary,
      summarySource: TaskSessionSummarySource.RULE,
      summaryUpdatedAt: event.timestamp,
      updatedAt: event.timestamp,
    });

    const task = this.boardTasks.find(link.taskId);
    if (task && !workerActive) {
      const links = this.taskSessions.listByTaskId(link.taskId);
      const aggregated = aggregateBoardTaskSummary(links);
      if (aggregated.length > 0) {
        this.boardTasks.update(link.taskId, {
          summary: aggregated,
          summaryUpdatedAt: event.timestamp,
          updatedAt: event.timestamp,
        });
      }
      const view = await this.taskSync.loadTaskView(link.taskId);
      if (view) {
        this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view, event.timestamp);
      }
    }

    this.notifySessionWaiters(link.taskId);
    return result;
  }

  /** 启动或继续驱动某个 Task 的 Worker（同 Task 串行，不同 Task 并发）。 */
  public dispatchTaskObjective(input: DispatchTaskWorkerInput): Promise<void> {
    if (this.isClosed) return Promise.resolve();
    const task = this.boardTasks.find(input.taskId);
    if (!task || task.archivedAt !== null) {
      throw new Error("目标任务不存在或已归档");
    }

    const existing = this.activeWorkers.get(input.taskId);
    if (existing) {
      existing.pendingInstructions.push(input.instruction);
      return existing.promise;
    }

    const generation = (this.generationByTaskId.get(input.taskId) ?? 0) + 1;
    this.generationByTaskId.set(input.taskId, generation);

    const active: ActiveTaskWorker = {
      abortController: new AbortController(),
      agent: null,
      didReportResult: false,
      generation,
      originImMessageId: input.originImMessageId ?? null,
      pendingInstructions: [],
      promise: Promise.resolve(),
      providerId: null,
      taskId: input.taskId,
      waitCancelers: new Set(),
    };
    this.activeWorkers.set(input.taskId, active);

    const runPromise = this.runWorkerLoop(active, input.instruction).finally(() => {
      if (this.activeWorkers.get(input.taskId) === active) {
        this.activeWorkers.delete(input.taskId);
      }
      this.taskSync.syncTaskSlot(input.taskId);
    });
    active.promise = runPromise;
    return runPromise;
  }

  /**
   * 用户插话纠偏正在运行的 Task：
   * - 若 Worker 正在 wait_task_sessions 等待，立即中断等待并注入新指令；
   * - 若 Worker 正在 LLM 循环，使用 pi-agent-core steer 步间注入；
   * - 若 Worker 当前未运行，直接启动新一轮 Worker 处理该指令。
   */
  public steerTask(
    taskId: string,
    instruction: string,
    originImMessageId?: string | null,
  ): Promise<void> {
    const active = this.activeWorkers.get(taskId);
    if (!active) {
      return this.dispatchTaskObjective({
        instruction,
        ...(originImMessageId === undefined ? {} : { originImMessageId }),
        taskId,
      });
    }

    const steerMessage: AgentMessage = {
      content: `用户最新插话指令（请立即评估并按此调整或回复）：\n${instruction}`,
      role: "user",
      timestamp: Date.now(),
    };
    if (active.agent !== null) {
      active.agent.steer(steerMessage);
    } else {
      active.pendingInstructions.push(instruction);
    }
    for (const cancel of active.waitCancelers) {
      cancel("user_steered");
    }
    return active.promise;
  }

  /** 停止指定 Task 的 Worker（递增 generation 防止竞态发卡）并停止旗下活跃 Session。 */
  public async stopTask(taskId: string): Promise<boolean> {
    const nextGeneration = (this.generationByTaskId.get(taskId) ?? 0) + 1;
    this.generationByTaskId.set(taskId, nextGeneration);

    const active = this.activeWorkers.get(taskId);
    if (active) {
      active.pendingInstructions.length = 0;
      active.abortController.abort(new Error("Task worker stopped"));
      for (const cancel of active.waitCancelers) {
        cancel("task_stopped");
      }
      active.agent?.abort();
    }

    const links = this.taskSessions.listByTaskId(taskId);
    for (const link of links) {
      if (this.sessionOps.isSessionActive(link.sessionId)) {
        this.sessionOps.stopSession(link.sessionId);
      }
    }

    if (active) {
      await active.promise.catch(() => undefined);
    }
    return active !== undefined;
  }

  public async close(): Promise<void> {
    this.isClosed = true;
    const taskIds = [...this.activeWorkers.keys()];
    await Promise.allSettled(taskIds.map((taskId) => this.stopTask(taskId)));
  }

  /** 提交 Task Worker 终态结果：事务复核状态防竞态 → 更新 Task → 过期旧卡并原子发新卡 → 静默同步调度分段。 */
  public async commitWorkerReport(
    taskId: string,
    expectedGeneration: number,
    input: CommitTaskWorkerReportInput,
  ): Promise<CommitTaskWorkerReportResult> {
    const links = this.taskSessions.listByTaskId(taskId);

    if (input.outcome === TaskWorkerReportOutcome.READY) {
      const runningSessions = links.filter((link) =>
        this.sessionOps.isSessionActive(link.sessionId),
      );
      if (runningSessions.length > 0) {
        return {
          ok: false,
          reason: `仍有 ${runningSessions.length} 个关联会话正在执行中，请先等待完成再提交 ready`,
        };
      }
      const queuedCount = this.dispatchQueue.list({
        statuses: [DispatchQueueStatus.QUEUED],
        taskId,
      }).length;
      if (queuedCount > 0) {
        return {
          ok: false,
          reason: `仍有 ${queuedCount} 条排队消息未执行，请先等待完成再提交 ready`,
        };
      }
      for (const link of links) {
        const approvals = this.interactions.listPendingApprovals({ sessionId: link.sessionId });
        const inputs = this.interactions.listPendingInputs({ sessionId: link.sessionId });
        if (approvals.length > 0 || inputs.length > 0) {
          return {
            ok: false,
            reason: `会话 ${link.sessionId} 存在待处理审批或提问，不能提交 ready`,
          };
        }
      }
    }

    const now = Date.now();
    const notice = sanitizeSchedulerTraceText(input.notice.trim(), MAX_NOTICE_LENGTH);
    const summary = sanitizeSchedulerTraceText(input.summary.trim(), MAX_SUMMARY_LENGTH);

    const txResult = this.scheduler.runInImmediateTransaction(() => {
      if (this.generationByTaskId.get(taskId) !== expectedGeneration) {
        return { ok: false as const, reason: "任务轮次已被新操作作废", superseded: true };
      }
      const task = this.boardTasks.find(taskId);
      if (!task || task.archivedAt !== null || task.status === BoardTaskStatus.COMPLETED) {
        return {
          ok: false as const,
          reason: "任务已删除、归档或标记完成，取消过时汇报",
          superseded: true,
        };
      }

      const nextStatus =
        input.outcome === TaskWorkerReportOutcome.READY
          ? BoardTaskStatus.CONFIRMATION
          : BoardTaskStatus.WAITING;
      const nextAttentionKind =
        input.outcome === TaskWorkerReportOutcome.READY
          ? TaskAttentionKind.CONFIRMATION
          : input.outcome === TaskWorkerReportOutcome.BLOCKED
            ? TaskAttentionKind.BLOCKED
            : input.outcome === TaskWorkerReportOutcome.NEEDS_INPUT
              ? TaskAttentionKind.INPUT
              : TaskAttentionKind.FAILED;
      const nextAttentionReason = input.outcome === TaskWorkerReportOutcome.READY ? null : summary;

      this.boardTasks.update(taskId, {
        attentionKind: nextAttentionKind,
        attentionReason: nextAttentionReason,
        status: nextStatus,
        summary,
        summaryUpdatedAt: now,
        updatedAt: now,
      });

      for (const link of links) {
        this.taskSessions.update(link.sessionId, {
          ...(input.outcome === TaskWorkerReportOutcome.READY
            ? { executionStatus: TaskSessionExecutionStatus.READY }
            : {}),
          pendingWorkerReview: false,
          updatedAt: now,
        });
      }

      const cardKind =
        input.outcome === TaskWorkerReportOutcome.READY
          ? SchedulerCardKind.TASK_CONFIRMATION
          : SchedulerCardKind.TASK_FAILURE;
      const sessionHighlights =
        input.sessionHighlights !== undefined && input.sessionHighlights.length > 0
          ? input.sessionHighlights
          : links.map((link) => ({
              changedFileCount: link.lastRunResult?.changedFiles.length ?? 0,
              ...(link.roleLabel ? { roleLabel: link.roleLabel } : {}),
              sessionId: link.sessionId,
              status: link.lastRunResult?.terminalStatus ?? link.executionStatus,
            }));

      const appended = this.scheduler.appendMessage({
        cardKind,
        cardPayload: {
          outcome: input.outcome,
          sessionHighlights,
          summary,
          taskId: task.id,
          taskTitle: task.title,
        },
        cardRefId: task.id,
        cardStatus: SchedulerCardStatus.ACTIVE,
        createdAt: now,
        expireActiveCard: {
          cardKind,
          cardRefId: task.id,
        },
        mentionedTaskIds: [task.id],
        role: SchedulerMessageRole.ASSISTANT,
        text: notice,
      });

      return {
        activeSegmentId: this.scheduler.getContextState().activeSegmentId,
        expiredMessages: appended.expiredMessages,
        imMessage: appended.message,
        ok: true as const,
        taskTitle: task.title,
      };
    });

    if (!txResult.ok) {
      return txResult;
    }

    for (const expired of txResult.expiredMessages) {
      this.broker.publish(TaskCenterEventType.IM_MESSAGE_UPDATED, expired, now);
    }
    this.broker.publish(TaskCenterEventType.IM_MESSAGE_CREATED, txResult.imMessage, now);

    const view = await this.taskSync.loadTaskView(taskId);
    if (view) {
      this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view, now);
    }
    this.taskSync.syncTaskSlot(taskId);

    // 静默写入调度 Agent 当前分段（DSH 风格 notice：不唤醒调度模型，不改运行中内存数组）。
    await this.segmentStore
      .appendNotice(txResult.activeSegmentId, {
        imMessageId: txResult.imMessage.id,
        source: "task_worker",
        summary,
        taskId,
        text: `[TaskWorker 汇报已直达用户 IM] 任务「${txResult.taskTitle}」(${taskId}) outcome=${input.outcome}。已发给用户的汇报：${notice}。摘要：${summary}`,
        timestamp: now,
      })
      .catch((error: unknown) => {
        this.onError(error, { taskId });
      });

    return {
      imMessage: txResult.imMessage,
      ok: true,
    };
  }

  private async runWorkerLoop(active: ActiveTaskWorker, initialInstruction: string): Promise<void> {
    const taskId = active.taskId;
    try {
      const task = this.boardTasks.find(taskId);
      if (!task || task.archivedAt !== null) return;

      const [{ model, streamFn }, priorMessages, soulContent] = await Promise.all([
        this.resolveModel(),
        this.workerStore.loadMessages(taskId),
        this.loadSoulContent(),
      ]);

      if (active.abortController.signal.aborted) return;

      active.providerId = model.provider;
      const systemPrompt = this.buildSystemPrompt(taskId, soulContent);
      const tools = this.createWorkerTools(active);
      const agent = createAgent({
        messages: priorMessages,
        model,
        sessionId: `task-worker:${taskId}`,
        streamFn,
        systemPrompt,
        tools,
      });
      active.agent = agent;

      let persistedCount = priorMessages.length;
      const persistNewMessages = async () => {
        const currentMessages = agent.state.messages;
        if (currentMessages.length <= persistedCount) return;
        const delta = currentMessages.slice(persistedCount);
        persistedCount = currentMessages.length;
        await this.workerStore.appendMessages(taskId, delta);
      };

      await agent.prompt(initialInstruction);
      await persistNewMessages();

      while (!active.abortController.signal.aborted) {
        if (agent.hasQueuedMessages()) {
          await agent.continue();
          await persistNewMessages();
          continue;
        }
        const nextInstruction = active.pendingInstructions.shift();
        if (nextInstruction === undefined) break;
        active.didReportResult = false;
        await agent.prompt(nextInstruction);
        await persistNewMessages();
      }

      if (
        !active.abortController.signal.aborted &&
        !active.didReportResult &&
        this.generationByTaskId.get(taskId) === active.generation
      ) {
        await this.commitFallbackIfNeeded(active, agent.state.messages);
      }
    } catch (error: unknown) {
      if (active.abortController.signal.aborted) return;
      this.onError(error, { taskId });
      if (!active.didReportResult && this.generationByTaskId.get(taskId) === active.generation) {
        const message = sanitizeSchedulerTraceText(
          error instanceof Error ? error.message : String(error),
          300,
        );
        await this.commitWorkerReport(taskId, active.generation, {
          notice: `任务执行协调失败：${message}`,
          outcome: TaskWorkerReportOutcome.FAILED,
          summary: `协调异常：${message}`,
        });
      }
    }
  }

  private async commitFallbackIfNeeded(
    active: ActiveTaskWorker,
    messages: readonly AgentMessage[],
  ): Promise<void> {
    const taskId = active.taskId;
    const links = this.taskSessions.listByTaskId(taskId);
    const hasBusy =
      links.some((link) => this.sessionOps.isSessionActive(link.sessionId)) ||
      this.dispatchQueue.list({ statuses: [DispatchQueueStatus.QUEUED], taskId }).length > 0;
    if (hasBusy) return;

    const hasFailure = links.some(
      (link) =>
        link.lastRunResult?.terminalStatus === TaskRunTerminalStatus.FAILED ||
        link.lastRunResult?.terminalStatus === TaskRunTerminalStatus.ABORTED,
    );
    const workerText = extractWorkerFinalAssistantText(messages);
    const aggregated = aggregateBoardTaskSummary(links);
    const fallbackText =
      workerText ||
      aggregated ||
      (hasFailure ? "部分关联会话执行未完成，请查看详情。" : "任务执行已完成，请验收。");
    const outcome = hasFailure ? TaskWorkerReportOutcome.FAILED : TaskWorkerReportOutcome.READY;

    await this.commitWorkerReport(taskId, active.generation, {
      notice: sanitizeSchedulerTraceText(fallbackText, MAX_NOTICE_LENGTH),
      outcome,
      summary: sanitizeSchedulerTraceText(aggregated || fallbackText, MAX_SUMMARY_LENGTH),
    });
  }

  private async loadSoulContent(): Promise<string> {
    try {
      const doc = await this.memory.readFile(SCHEDULER_SOUL_SOURCE_ID);
      return doc.content;
    } catch {
      return "";
    }
  }

  private buildSystemPrompt(taskId: string, soulContent: string): string {
    const task = this.boardTasks.find(taskId);
    const workspaces = this.workspaces.list();
    const workspaceById = new Map(workspaces.map((ws) => [ws.id, ws]));
    const links = this.taskSessions.listByTaskId(taskId);

    return buildTaskWorkerSystemPrompt({
      objective: task?.objective ?? "",
      sessions: links.map((link) => {
        const session = this.sessions.find(link.sessionId);
        const ws = session ? (workspaceById.get(session.workspaceId) ?? null) : null;
        return {
          executionStatus: link.executionStatus,
          lastSummary: link.summary,
          roleLabel: link.roleLabel,
          sessionId: link.sessionId,
          workspaceName: formatWorkspaceName(ws),
        };
      }),
      soulContent,
      taskId,
      title: task?.title ?? taskId,
      workspaces: workspaces.map((ws) => ({
        id: ws.id,
        name: formatWorkspaceName(ws),
      })),
    });
  }

  private createWorkerTools(active: ActiveTaskWorker): readonly AgentTool[] {
    const taskId = active.taskId;

    const spawnTool = {
      description:
        "在当前任务下创建一个新的普通 Session 并以用户可见消息派发首条工作指令。返回 sessionId 与派发状态。",
      label: "Spawn task session",
      name: "spawn_task_session",
      parameters: SpawnTaskSessionParams,
      execute: async (_toolCallId: string, input: SpawnTaskSessionInput) => {
        const task = this.boardTasks.find(taskId);
        if (!task || task.archivedAt !== null) {
          throw new Error("当前任务已不存在或已归档");
        }
        const session = await this.sessionOps.createSession({
          approvalPolicy: task.approvalPolicy,
          ...(input.title === undefined ? {} : { title: input.title }),
          workspaceId: input.workspaceId,
        });
        await this.taskSync.attachSession({
          ...(input.readOnlyHint === undefined ? {} : { isReadOnlyHint: input.readOnlyHint }),
          ...(input.roleLabel === undefined ? {} : { roleLabel: input.roleLabel }),
          sessionId: session.id,
          taskId,
        });
        const delivery = await this.sessionOps.deliverToSession({
          input: {
            attachments: [],
            prompt: input.prompt,
            references: [],
          },
          originImMessageId: active.originImMessageId,
          sessionId: session.id,
          source: DispatchSource.SCHEDULER,
        });
        return asToolResult({
          queued: delivery.queued,
          ...(delivery.runId === undefined ? {} : { runId: delivery.runId }),
          sessionId: session.id,
          workspaceId: session.workspaceId,
        });
      },
    };

    const dispatchTool = {
      description:
        "向当前任务下已关联的普通 Session 发送一条对用户可见的消息（附身深聊）。不能派发给其他任务的会话。",
      label: "Dispatch to session",
      name: "dispatch_to_session",
      parameters: DispatchToSessionParams,
      execute: async (_toolCallId: string, input: DispatchToSessionInput) => {
        this.requireSessionInTask(taskId, input.sessionId);
        const delivery = await this.sessionOps.deliverToSession({
          ...(input.deliveryMode === undefined ? {} : { deliveryMode: input.deliveryMode }),
          input: {
            attachments: [],
            prompt: input.prompt,
            references: [],
          },
          originImMessageId: active.originImMessageId,
          sessionId: input.sessionId,
          source: DispatchSource.SCHEDULER,
        });
        return asToolResult({
          queued: delivery.queued,
          ...(delivery.runId === undefined ? {} : { runId: delivery.runId }),
          sessionId: input.sessionId,
        });
      },
    };

    const waitTool = {
      description:
        "等待当前任务下指定（或全部进行中）的普通 Session 跑完本轮，并返回每个 Session 去思考链后的纯文本结果与变更文件列表。returnOn='all' 等全部停下，'any' 任一停下即返回。",
      label: "Wait task sessions",
      name: "wait_task_sessions",
      parameters: WaitTaskSessionsParams,
      execute: async (_toolCallId: string, input: WaitTaskSessionsInput, signal?: AbortSignal) => {
        const result = await this.waitForTaskSessions(active, input, signal);
        return asToolResult(result);
      },
    };

    const readResultTool = {
      description: "读取当前任务下某个关联 Session 最近一次 Run 提取出的去思考链纯文本结果。",
      label: "Read session result",
      name: "read_session_result",
      parameters: ReadSessionResultParams,
      execute: async (_toolCallId: string, input: ReadSessionResultInput) => {
        const link = this.requireSessionInTask(taskId, input.sessionId);
        return asToolResult(this.formatSessionResultSnapshot(link));
      },
    };

    const reportTool = {
      description:
        "当当前任务达到可验收状态（ready）或确实受阻/失败/需用户拍板（blocked/failed/needs_input）时调用，直接向用户 IM 发送自然汇报与操作卡片并同步摘要。",
      label: "Report task result",
      name: "report_task_result",
      parameters: ReportTaskResultParams,
      execute: async (_toolCallId: string, input: ReportTaskResultToolInput) => {
        const committed = await this.commitWorkerReport(taskId, active.generation, {
          notice: input.notice,
          outcome: input.outcome,
          ...(input.sessionHighlights === undefined
            ? {}
            : { sessionHighlights: input.sessionHighlights }),
          summary: input.summary,
        });
        if (committed.ok) {
          active.didReportResult = true;
          return asToolResult({
            imMessageId: committed.imMessage.id,
            ok: true,
          });
        }
        return asToolResult({
          ok: false,
          reason: committed.reason,
          ...(committed.superseded ? { superseded: true } : {}),
        });
      },
    };

    return [
      spawnTool,
      dispatchTool,
      waitTool,
      readResultTool,
      reportTool,
    ] as unknown as AgentTool[];
  }

  private requireSessionInTask(taskId: string, sessionId: string): TaskSessionRecord {
    const link = this.taskSessions.findBySessionId(sessionId);
    if (!link || link.taskId !== taskId) {
      throw new Error(`会话 ${sessionId} 不属于当前任务 ${taskId}`);
    }
    return link;
  }

  private isSessionInFlight(sessionId: string): boolean {
    if (this.sessionOps.isSessionActive(sessionId)) return true;
    const queued = this.dispatchQueue.list({
      sessionId,
      statuses: [DispatchQueueStatus.QUEUED],
    });
    return queued.length > 0;
  }

  private formatSessionResultSnapshot(link: TaskSessionRecord) {
    return {
      executionStatus: link.executionStatus,
      inFlight: this.isSessionInFlight(link.sessionId),
      lastRunResult: link.lastRunResult,
      roleLabel: link.roleLabel,
      sessionId: link.sessionId,
      summary: link.summary,
    };
  }

  private async waitForTaskSessions(
    active: ActiveTaskWorker,
    input: WaitTaskSessionsInput,
    signal?: AbortSignal,
  ): Promise<{
    interruptedReason?: string;
    sessions: ReturnType<TaskWorkerService["formatSessionResultSnapshot"]>[];
    timedOut?: boolean;
  }> {
    const taskId = active.taskId;
    const allLinks = this.taskSessions.listByTaskId(taskId);
    const targetSessionIds =
      input.sessionIds !== undefined && input.sessionIds.length > 0
        ? input.sessionIds.map((sessionId) => {
            this.requireSessionInTask(taskId, sessionId);
            return sessionId;
          })
        : allLinks.map((link) => link.sessionId);

    const returnOn = input.returnOn ?? "all";
    const isSatisfied = () => {
      if (targetSessionIds.length === 0) return true;
      if (returnOn === "any") {
        return targetSessionIds.some((sessionId) => !this.isSessionInFlight(sessionId));
      }
      return targetSessionIds.every((sessionId) => !this.isSessionInFlight(sessionId));
    };

    let interruptedReason: string | undefined;
    let timedOut = false;

    if (!isSatisfied()) {
      await new Promise<void>((resolveWait) => {
        let settled = false;
        const finish = (reason?: string, isTimeout = false) => {
          if (settled) return;
          settled = true;
          if (reason !== undefined) interruptedReason = reason;
          if (isTimeout) timedOut = true;
          clearTimeout(timer);
          active.waitCancelers.delete(onInterrupt);
          this.removeSessionWaiter(taskId, onSessionUpdate);
          active.abortController.signal.removeEventListener("abort", onAbort);
          signal?.removeEventListener("abort", onAbort);
          resolveWait();
        };

        const onSessionUpdate = () => {
          if (isSatisfied()) finish();
        };
        const onInterrupt = (reason: string) => finish(reason);
        const onAbort = () => finish("aborted");

        const timer = setTimeout(() => finish("wait_timeout", true), this.waitTimeoutMs);
        active.waitCancelers.add(onInterrupt);
        this.addSessionWaiter(taskId, onSessionUpdate);
        active.abortController.signal.addEventListener("abort", onAbort, { once: true });
        signal?.addEventListener("abort", onAbort, { once: true });

        if (active.abortController.signal.aborted || signal?.aborted) {
          finish("aborted");
        } else if (isSatisfied()) {
          finish();
        }
      });
    }

    await Promise.allSettled(
      targetSessionIds.map(
        (sessionId) => this.inFlightExtractionsBySession.get(sessionId) ?? Promise.resolve(),
      ),
    );

    const updatedLinks = targetSessionIds.flatMap((sessionId) => {
      const link = this.taskSessions.findBySessionId(sessionId);
      return link ? [link] : [];
    });

    return {
      ...(interruptedReason === undefined ? {} : { interruptedReason }),
      sessions: updatedLinks.map((link) => this.formatSessionResultSnapshot(link)),
      ...(timedOut ? { timedOut: true } : {}),
    };
  }

  private addSessionWaiter(taskId: string, callback: () => void): void {
    const existing = this.sessionWaitersByTaskId.get(taskId);
    if (existing) existing.add(callback);
    else this.sessionWaitersByTaskId.set(taskId, new Set([callback]));
  }

  private removeSessionWaiter(taskId: string, callback: () => void): void {
    const existing = this.sessionWaitersByTaskId.get(taskId);
    if (!existing) return;
    existing.delete(callback);
    if (existing.size === 0) {
      this.sessionWaitersByTaskId.delete(taskId);
    }
  }

  private notifySessionWaiters(taskId: string): void {
    const waiters = this.sessionWaitersByTaskId.get(taskId);
    if (!waiters) return;
    for (const callback of [...waiters]) {
      callback();
    }
  }

  public getMaxConcurrentTasks(): number {
    return this.appSettings.getTaskCenterMaxConcurrentTasks();
  }
}
