import { randomUUID } from "node:crypto";
import {
  type HarnessEvent,
  HarnessEventType,
  type QueuedRunInput,
  type RunId,
  type RunUserInput,
  type SessionId,
} from "@pi-harness/agent-runtime";
import {
  BoardTaskStatus,
  DispatchDeliveryMode,
  DispatchPauseReason,
  DispatchPriority,
  DispatchQueueStatus,
  DispatchQueueSubmitAction,
  DispatchSource,
  SessionRunDispatchStatus,
  TaskCenterErrorCode,
  TaskCenterEventType,
} from "../schemas/board-task.js";
import type { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import type { BoardTaskRecord, BoardTaskRepository } from "../storage/board-task-repository.js";
import type { AppSettingRepository, SessionRepository } from "../storage/database.js";
import type {
  DispatchQueueRecord,
  DispatchQueueRepository,
} from "../storage/dispatch-queue-repository.js";
import type { TaskSessionRepository } from "../storage/task-session-repository.js";
import {
  parseDispatchPayload,
  serializeDispatchPayload,
  stripDispatchPayloadAttachmentData,
  updateDispatchPayloadPrompt,
} from "../utils/dispatch-queue-payload.js";
import type { TaskSlotSyncOptions } from "./board-task-service.js";
import { type RunAccepted, SessionErrorCode, SessionServiceError } from "./session-service.js";

const PENDING_QUEUE_STATUSES: readonly DispatchQueueStatus[] = [
  DispatchQueueStatus.QUEUED,
  DispatchQueueStatus.PAUSED,
];

const PRIORITY_RANK: Record<DispatchPriority, number> = {
  [DispatchPriority.FORCE_NOW]: 0,
  [DispatchPriority.HUMAN_WAKE]: 1,
  [DispatchPriority.NORMAL]: 2,
};

type RunTerminalOutcome = "completed" | "failed" | "aborted";

export const DispatchQueueErrorCode = {
  INVALID_INPUT: TaskCenterErrorCode.TASK_INVALID,
  NOT_EDITABLE: TaskCenterErrorCode.QUEUE_ITEM_NOT_EDITABLE,
  NOT_FOUND: TaskCenterErrorCode.QUEUE_ITEM_NOT_FOUND,
  SESSION_REJECTED: TaskCenterErrorCode.DISPATCH_SESSION_REJECTED,
  SESSION_RUNNING: TaskCenterErrorCode.QUEUE_ITEM_SESSION_RUNNING,
} as const;

export type DispatchQueueErrorCode =
  (typeof DispatchQueueErrorCode)[keyof typeof DispatchQueueErrorCode];

export class DispatchQueueServiceError extends Error {
  public constructor(
    public readonly code: DispatchQueueErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DispatchQueueServiceError";
  }
}

export interface SlotSchedulerSessionOperations {
  followUpRun(sessionId: SessionId, runId: RunId, input: RunUserInput): Promise<QueuedRunInput>;
  getActiveRunId(sessionId: SessionId): RunId | null;
  isSessionActive(sessionId: SessionId): boolean;
  startRun(sessionId: SessionId, input: RunUserInput): Promise<RunAccepted>;
  steerRun(sessionId: SessionId, runId: RunId, input: RunUserInput): Promise<void>;
}

export interface SlotSchedulerTaskSync {
  syncSessionQueueChanged(sessionId: SessionId): unknown;
}

export interface SlotSnapshot {
  activeTaskIds: readonly string[];
  activeTaskSessionCount: number;
  activeTaskUsed: number;
  directRunningSessionIds: readonly string[];
  maxConcurrentTasks: number;
  pausedCount: number;
  pausedRestartCount: number;
  queuedCount: number;
  queuedTaskCount: number;
  queuePaused: boolean;
}

export interface DispatchQueueListResult {
  items: readonly DispatchQueueRecord[];
  pausedRestartCount: number;
  queuePaused: boolean;
  slots: SlotSnapshot;
}

export interface EnqueueOrDeliverInput {
  deliveryMode?: DispatchDeliveryMode;
  handbackCount?: number;
  input: RunUserInput;
  originImMessageId?: string | null;
  priority?: DispatchPriority;
  /** 仅在 /$chatId 用户对存在待执行队列的空闲任务会话发消息时生效：默认 send_now。 */
  queueAction?: DispatchQueueSubmitAction;
  rejectedSessionIds?: readonly string[];
  sessionId: SessionId;
  source: DispatchSource;
}

export type EnqueueOrDeliverResult =
  | {
      runId: RunId;
      status: typeof SessionRunDispatchStatus.STARTED;
      title: string;
    }
  | {
      queueItem: DispatchQueueRecord;
      status: typeof SessionRunDispatchStatus.QUEUED;
      title: string;
    }
  | {
      deliveryMode: typeof DispatchDeliveryMode.FOLLOW_UP | typeof DispatchDeliveryMode.STEER;
      queuedInput?: QueuedRunInput;
      runId: RunId;
      status: typeof SessionRunDispatchStatus.DELIVERED;
      title: string;
    };

export interface RunNowResult {
  item: DispatchQueueRecord;
  runId?: RunId;
  slots: SlotSnapshot;
  started: boolean;
}

export interface StartupRecoveryResult {
  newlyPausedCount: number;
  pausedCount: number;
  queuePaused: boolean;
}

export interface ResumeAllResult {
  queuePaused: boolean;
  resumedCount: number;
  slots: SlotSnapshot;
}

interface TaskPumpCandidate {
  bestCreatedAt: number;
  bestPriorityRank: number;
  hasForceNow: boolean;
  heads: readonly DispatchQueueRecord[];
  taskId: string;
}

function normalizeDispatchInput(input: RunUserInput): RunUserInput {
  const normalized: RunUserInput = {
    attachments: input.attachments ?? [],
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    prompt: input.prompt.trim(),
    references: input.references ?? [],
  };
  if (
    !normalized.prompt &&
    normalized.attachments.length === 0 &&
    normalized.references.length === 0
  ) {
    throw new SessionServiceError(SessionErrorCode.EMPTY_PROMPT, "消息内容不能为空");
  }
  return normalized;
}

function compareTaskCandidates(left: TaskPumpCandidate, right: TaskPumpCandidate): number {
  const rankDiff = left.bestPriorityRank - right.bestPriorityRank;
  if (rankDiff !== 0) return rankDiff;
  return left.bestCreatedAt - right.bestCreatedAt;
}

/**
 * Task 级并发槽位调度器：
 * - 并发上限按活跃 Task 数计数（maxConcurrentTasks）；轮到某个 Task 后，其下所有空闲且有 queued 消息的 Session 一起并行启动；
 * - 单个 Session 内部的多条待执行消息仍逐条按序消费，失败/中止仅暂停该 Session 剩余 queued 项；
 * - 未关联 Task 的普通独立会话、用户在 /$chatId 中选择的「直接发送」与单条「立即执行（runNow）」均直接执行，不占 Task 槽位；
 * - 其中 runNow 全程脱离队列与槽位管理：不改写同会话其余排队项的顺序与状态，运行中与结束后都不申请或回占 Task 槽位；
 * - 已持槽的 Task 停下来等待用户判定处理（待审批、待提问、待确认计划、失败、中止、受阻、待验收或含 prior_run_failed 暂停项）仍视为运行周期内，继续占据槽位，直到确认完成（completed）、归档或删除后释放。
 */
export class SessionSlotScheduler {
  private readonly activeTaskIds = new Set<string>();
  private readonly activeTaskRunsByTaskId = new Map<string, Set<SessionId>>();
  private readonly taskIdByActiveTaskSession = new Map<SessionId, string>();
  private readonly directRunSessions = new Set<SessionId>();
  private readonly detachedRunSessions = new Set<SessionId>();
  private readonly launchingTokens = new Map<SessionId, symbol>();
  private readonly lastRunOutcomeBySession = new Map<SessionId, RunTerminalOutcome>();
  private queuePaused = false;
  private pausedRestartCount = 0;
  private isClosed = false;
  private isTaskWorkerAwaitingResult: ((taskId: string) => boolean) | null = null;
  private onQueuePausedResolved: (() => void) | null = null;

  public constructor(
    private readonly dispatchQueue: DispatchQueueRepository,
    private readonly sessions: SessionRepository,
    private readonly taskSessions: TaskSessionRepository,
    private readonly appSettings: AppSettingRepository,
    private readonly boardTasks: BoardTaskRepository,
    private readonly broker: TaskCenterEventBroker,
    private readonly sessionOps: SlotSchedulerSessionOperations,
    private readonly taskSync: SlotSchedulerTaskSync,
    private readonly onBackgroundError: (
      error: unknown,
      context: { itemId?: string; sessionId: string },
    ) => void = () => undefined,
  ) {}

  public getSlotSnapshot(): SlotSnapshot {
    const pending = this.dispatchQueue.list({
      statuses: PENDING_QUEUE_STATUSES,
    });
    let queuedCount = 0;
    let pausedCount = 0;
    const queuedTaskIds = new Set<string>();
    for (const item of pending) {
      if (item.status === DispatchQueueStatus.QUEUED) {
        queuedCount += 1;
        if (!this.activeTaskIds.has(item.taskId)) {
          queuedTaskIds.add(item.taskId);
        }
      } else if (item.status === DispatchQueueStatus.PAUSED) {
        pausedCount += 1;
      }
    }
    return {
      activeTaskIds: [...this.activeTaskIds],
      activeTaskSessionCount: this.taskIdByActiveTaskSession.size,
      activeTaskUsed: this.activeTaskIds.size,
      directRunningSessionIds: [...this.directRunSessions],
      maxConcurrentTasks: this.getMaxConcurrentTasks(),
      pausedCount,
      pausedRestartCount: this.pausedRestartCount,
      queuedCount,
      queuedTaskCount: queuedTaskIds.size,
      queuePaused: this.queuePaused,
    };
  }

  public isQueuePaused(): boolean {
    return this.queuePaused;
  }

  public getPausedRestartCount(): number {
    return this.pausedRestartCount;
  }

  public holdsTaskSlot(taskId: string): boolean {
    return this.activeTaskIds.has(taskId);
  }

  public isDirectRunSession(sessionId: SessionId): boolean {
    return this.directRunSessions.has(sessionId);
  }

  /** 判断 Worker 是否仍在协调任务，提交汇报后的收尾阶段可释放槽位。 */
  public setTaskWorkerAwaitingResultCheck(check: (taskId: string) => boolean): void {
    this.isTaskWorkerAwaitingResult = check;
  }

  public setQueuePausedResolvedObserver(observer: () => void): void {
    this.onQueuePausedResolved = observer;
  }

  public listQueue(
    filter: { includeResolved?: boolean; sessionId?: string; taskId?: string } = {},
  ): DispatchQueueListResult {
    const items = this.dispatchQueue.list({
      ...(filter.sessionId === undefined ? {} : { sessionId: filter.sessionId }),
      ...(filter.taskId === undefined ? {} : { taskId: filter.taskId }),
      ...(filter.includeResolved ? {} : { statuses: PENDING_QUEUE_STATUSES }),
    });
    return {
      items,
      pausedRestartCount: this.pausedRestartCount,
      queuePaused: this.queuePaused,
      slots: this.getSlotSnapshot(),
    };
  }

  /**
   * daemon 重启恢复：在 recoverInterruptedRuns() 之后调用。
   * 将重启前遗留的 queued 记录批量暂停（daemon_restarted），并置 queuePaused = true 防止自动发车。
   */
  public recoverOnStartup(): StartupRecoveryResult {
    const now = Date.now();
    const newlyPausedCount = this.dispatchQueue.pauseAllQueued(
      DispatchPauseReason.DAEMON_RESTARTED,
      now,
    );
    const restartPaused = this.dispatchQueue
      .list({ statuses: [DispatchQueueStatus.PAUSED] })
      .filter((item) => item.pauseReason === DispatchPauseReason.DAEMON_RESTARTED);
    this.pausedRestartCount = restartPaused.length;
    this.queuePaused = restartPaused.length > 0;
    const restoredSlots = this.restoreDecisionTaskSlots();
    if (newlyPausedCount > 0) {
      this.publishQueueChanged({});
    }
    if (newlyPausedCount > 0 || restoredSlots > 0) {
      this.publishSlotsChanged();
    }
    return {
      newlyPausedCount,
      pausedCount: restartPaused.length,
      queuePaused: this.queuePaused,
    };
  }

  /** 解除重启暂停态，将 pause_reason = 'daemon_restarted' 的排队项恢复为 queued 并触发 pump()。 */
  public resumeAllPaused(): ResumeAllResult {
    const now = Date.now();
    const affectedSessions = new Set(
      this.dispatchQueue
        .list({ statuses: [DispatchQueueStatus.PAUSED] })
        .filter((item) => item.pauseReason === DispatchPauseReason.DAEMON_RESTARTED)
        .map((item) => item.sessionId),
    );
    const resumedCount = this.dispatchQueue.resumePausedByReason(
      DispatchPauseReason.DAEMON_RESTARTED,
      now,
    );
    this.queuePaused = false;
    this.pausedRestartCount = 0;
    this.onQueuePausedResolved?.();
    for (const sessionId of affectedSessions) {
      this.taskSync.syncSessionQueueChanged(sessionId);
    }
    this.publishQueueChanged({});
    this.publishSlotsChanged();
    this.pump();
    return {
      queuePaused: this.queuePaused,
      resumedCount,
      slots: this.getSlotSnapshot(),
    };
  }

  /** 最大并发任务数变更后刷新快照并尝试拉起等待中的 Task。 */
  public onSettingsChanged(): void {
    if (this.isClosed) return;
    this.publishSlotsChanged();
    this.pump();
  }

  /** 统一投递入口：调度 Agent 派发与 /$chatId 手动发送共用。 */
  public async enqueueOrDeliver(request: EnqueueOrDeliverInput): Promise<EnqueueOrDeliverResult> {
    const session = this.sessions.find(request.sessionId);
    if (!session) {
      throw new SessionServiceError(SessionErrorCode.NOT_FOUND, "Session 不存在");
    }
    if (request.rejectedSessionIds?.includes(request.sessionId)) {
      throw new DispatchQueueServiceError(
        DispatchQueueErrorCode.SESSION_REJECTED,
        "该会话已退回此消息，不能重复派发到同一会话",
      );
    }
    const normalizedInput = normalizeDispatchInput(request.input);
    const taskId = this.findTaskId(request.sessionId);
    const isRunning = this.isSessionBusy(request.sessionId);

    // 1. 未关联 Task 的普通独立会话：不占 Task 槽位、不进入 session_dispatch_queue，始终直接执行。
    if (taskId === null) {
      if (request.source !== DispatchSource.USER_DIRECT) {
        throw new DispatchQueueServiceError(
          DispatchQueueErrorCode.INVALID_INPUT,
          "调度派发前须先将会话关联到任务",
        );
      }
      if (isRunning) {
        const activeRunId = this.sessionOps.getActiveRunId(request.sessionId);
        // isRunning判断范围比activeRunid更宽泛, 可能正处于这个run启动/收尾/撤销重应用文件变更,这里一起认为有活动run
        if (activeRunId === null) {
          throw new SessionServiceError(SessionErrorCode.BUSY, "Session 已有活动 Run");
        }
        return this.deliverToRunningSession(
          request.sessionId,
          activeRunId,
          session.title,
          normalizedInput,
          request.deliveryMode,
        );
      }
      // 直接发送
      const accepted = await this.launchDirectRun(request.sessionId, normalizedInput);
      return {
        runId: accepted.runId,
        status: SessionRunDispatchStatus.STARTED,
        title: accepted.title,
      };
    }

    const pendingItems = this.dispatchQueue.list({
      sessionId: request.sessionId,
      statuses: PENDING_QUEUE_STATUSES,
    });

    // 2. 已关联 Task 的会话正在运行：不新占槽位；steer 直达，无跨 Run 队列时 followUp 直达，否则入队保序。
    if (isRunning) {
      const activeRunId = this.sessionOps.getActiveRunId(request.sessionId);
      if (request.deliveryMode === DispatchDeliveryMode.STEER && activeRunId !== null) {
        return this.deliverToRunningSession(
          request.sessionId,
          activeRunId,
          session.title,
          normalizedInput,
          DispatchDeliveryMode.STEER,
        );
      }
      if (pendingItems.length === 0 && activeRunId !== null) {
        return this.deliverToRunningSession(
          request.sessionId,
          activeRunId,
          session.title,
          normalizedInput,
          DispatchDeliveryMode.FOLLOW_UP,
        );
      }
      const queued = this.enqueueRecord({
        deliveryMode: request.deliveryMode ?? DispatchDeliveryMode.NEW_RUN,
        ...(request.handbackCount === undefined ? {} : { handbackCount: request.handbackCount }),
        input: normalizedInput,
        ...(request.originImMessageId === undefined
          ? {}
          : { originImMessageId: request.originImMessageId }),
        priority: DispatchPriority.NORMAL,
        ...(request.rejectedSessionIds === undefined
          ? {}
          : { rejectedSessionIds: request.rejectedSessionIds }),
        sessionId: request.sessionId,
        source: request.source,
        taskId,
      });
      return {
        queueItem: queued,
        status: SessionRunDispatchStatus.QUEUED,
        title: session.title,
      };
    }

    // 3. 用户在 /$chatId 直接深聊空闲的任务会话：
    //    - 无待执行队列：直接执行，不占 Task 槽位；
    //    - 有待执行队列：由 queueAction 决定「跟在后面 (append)」或「直接发送 (send_now)」。
    if (request.source === DispatchSource.USER_DIRECT) {
      const action = request.queueAction ?? DispatchQueueSubmitAction.SEND_NOW;
      if (pendingItems.length > 0 && action === DispatchQueueSubmitAction.APPEND) {
        const queued = this.enqueueRecord({
          deliveryMode: request.deliveryMode ?? DispatchDeliveryMode.NEW_RUN,
          input: normalizedInput,
          priority: DispatchPriority.NORMAL,
          sessionId: request.sessionId,
          source: DispatchSource.USER_DIRECT,
          taskId,
        });
        return {
          queueItem: queued,
          status: SessionRunDispatchStatus.QUEUED,
          title: session.title,
        };
      }
      const accepted = await this.launchDirectRun(request.sessionId, normalizedInput);
      return {
        runId: accepted.runId,
        status: SessionRunDispatchStatus.STARTED,
        title: accepted.title,
      };
    }

    // 4. 调度派发到空闲的任务会话：
    //    - 若该 Session 已有 queued / paused 记录，按序追加队尾保序（不跳过队首 paused 项）。
    const effectivePriority = request.priority ?? DispatchPriority.NORMAL;
    if (pendingItems.length > 0) {
      const queued = this.enqueueRecord({
        deliveryMode: request.deliveryMode ?? DispatchDeliveryMode.NEW_RUN,
        ...(request.handbackCount === undefined ? {} : { handbackCount: request.handbackCount }),
        input: normalizedInput,
        ...(request.originImMessageId === undefined
          ? {}
          : { originImMessageId: request.originImMessageId }),
        priority: effectivePriority,
        ...(request.rejectedSessionIds === undefined
          ? {}
          : { rejectedSessionIds: request.rejectedSessionIds }),
        sessionId: request.sessionId,
        source: request.source,
        taskId,
      });
      this.pump();
      return {
        queueItem: queued,
        status: SessionRunDispatchStatus.QUEUED,
        title: session.title,
      };
    }

    //    - 该 Session 队列为空：若所属 Task 已持槽，或存在空闲 Task 槽位（且未重启暂停），直接并发启动。
    const canStartUnderPause =
      !this.queuePaused || effectivePriority === DispatchPriority.FORCE_NOW;
    const taskAlreadyActive = this.activeTaskIds.has(taskId);
    const canAcquireTaskSlot =
      taskAlreadyActive || this.activeTaskIds.size < this.getMaxConcurrentTasks();

    if (!this.isClosed && canStartUnderPause && canAcquireTaskSlot) {
      this.activeTaskIds.add(taskId);
      const now = Date.now();
      const auditRecord = this.dispatchQueue.enqueue({
        createdAt: now,
        deliveryMode: request.deliveryMode ?? DispatchDeliveryMode.NEW_RUN,
        ...(request.handbackCount === undefined ? {} : { handbackCount: request.handbackCount }),
        id: randomUUID(),
        ...(request.originImMessageId === undefined
          ? {}
          : { originImMessageId: request.originImMessageId }),
        payloadJson: serializeDispatchPayload(normalizedInput, {
          omitAttachmentData: true,
        }),
        position: 0,
        priority: effectivePriority,
        ...(request.rejectedSessionIds === undefined
          ? {}
          : { rejectedSessionIds: request.rejectedSessionIds }),
        sessionId: request.sessionId,
        source: request.source,
        status: DispatchQueueStatus.DISPATCHED,
        taskId,
      });
      const launchToken = Symbol("task-launch");
      this.launchingTokens.set(request.sessionId, launchToken);
      this.lastRunOutcomeBySession.delete(request.sessionId);
      this.registerActiveTaskSession(taskId, request.sessionId);
      this.publishSlotsChanged();
      try {
        const accepted = await this.sessionOps.startRun(request.sessionId, normalizedInput);
        this.dispatchQueue.update(auditRecord.id, {
          dispatchedRunId: accepted.runId,
          updatedAt: Date.now(),
        });
        return {
          runId: accepted.runId,
          status: SessionRunDispatchStatus.STARTED,
          title: accepted.title,
        };
      } catch (error: unknown) {
        this.dispatchQueue.delete(auditRecord.id);
        if (this.launchingTokens.get(request.sessionId) === launchToken) {
          this.launchingTokens.delete(request.sessionId);
        }
        this.unregisterActiveTaskSession(request.sessionId);
        this.reconcileTaskSlotMembership(taskId);
        this.publishSlotsChanged();
        this.pump();
        throw error;
      } finally {
        if (this.launchingTokens.get(request.sessionId) === launchToken) {
          this.launchingTokens.delete(request.sessionId);
        }
      }
    }

    const queued = this.enqueueRecord({
      deliveryMode: request.deliveryMode ?? DispatchDeliveryMode.NEW_RUN,
      ...(request.handbackCount === undefined ? {} : { handbackCount: request.handbackCount }),
      input: normalizedInput,
      ...(request.originImMessageId === undefined
        ? {}
        : { originImMessageId: request.originImMessageId }),
      priority: effectivePriority,
      ...(request.rejectedSessionIds === undefined
        ? {}
        : { rejectedSessionIds: request.rejectedSessionIds }),
      sessionId: request.sessionId,
      source: request.source,
      taskId,
    });
    return {
      queueItem: queued,
      status: SessionRunDispatchStatus.QUEUED,
      title: session.title,
    };
  }

  public updateItem(itemId: string, prompt: string): DispatchQueueRecord {
    const normalizedPrompt = prompt.trim();
    if (!normalizedPrompt) {
      throw new DispatchQueueServiceError(DispatchQueueErrorCode.INVALID_INPUT, "排队消息不能为空");
    }
    const current = this.requireEditableItem(itemId);
    const updatedPayload = updateDispatchPayloadPrompt(current.payloadJson, normalizedPrompt);
    const updated = this.dispatchQueue.update(itemId, {
      payloadJson: updatedPayload,
      updatedAt: Date.now(),
    });
    if (!updated) {
      throw new DispatchQueueServiceError(DispatchQueueErrorCode.NOT_FOUND, "待执行队列消息不存在");
    }
    this.publishQueueChanged({
      sessionId: updated.sessionId,
      taskId: updated.taskId,
    });
    return updated;
  }

  public cancelItem(itemId: string): DispatchQueueRecord {
    const current = this.requireEditableItem(itemId);
    const now = Date.now();
    if (!this.dispatchQueue.cancel(itemId, now)) {
      throw new DispatchQueueServiceError(
        DispatchQueueErrorCode.NOT_EDITABLE,
        "当前排队消息已开始执行或已取消，无法操作",
      );
    }
    this.refreshPausedRestartState();
    const cancelled = this.dispatchQueue.find(itemId) ?? {
      ...current,
      pauseReason: null,
      status: DispatchQueueStatus.CANCELLED,
      updatedAt: now,
    };
    this.taskSync.syncSessionQueueChanged(current.sessionId);
    this.reconcileTaskSlotMembership(current.taskId);
    this.publishQueueChanged({
      sessionId: current.sessionId,
      taskId: current.taskId,
    });
    this.publishSlotsChanged();
    this.pump();
    return cancelled;
  }

  /**
   * 单条「立即执行」：
   * - Session 空闲：仅将该条直接脱离队列独立启动（记录于 directRunSessions / detachedRunSessions），
   *   不重排也不修改同会话其余排队项的 position/priority/status/pauseReason，
   *   且运行中与结束后均不申请、不回占 Task 并发槽位（不受 maxConcurrentTasks 与 queuePaused 限制）；
   * - 启动前抛错：仅恢复该条原本的 status 与 pauseReason，不暂停其余排队项；
   * - Session running：返回 409 DISPATCH_QUEUE_SESSION_RUNNING。
   */
  public async runNow(itemId: string): Promise<RunNowResult> {
    const current = this.requireEditableItem(itemId);
    if (this.isSessionBusy(current.sessionId)) {
      throw new DispatchQueueServiceError(
        DispatchQueueErrorCode.SESSION_RUNNING,
        "该会话正在运行中，请等待当前轮完成后自动继续",
      );
    }
    if (this.isClosed) {
      return {
        item: current,
        slots: this.getSlotSnapshot(),
        started: false,
      };
    }

    const launchToken = Symbol("run-now-launch");
    this.launchingTokens.set(current.sessionId, launchToken);
    this.lastRunOutcomeBySession.delete(current.sessionId);
    this.directRunSessions.add(current.sessionId);
    this.detachedRunSessions.add(current.sessionId);

    // 仅将目标项标记为 dispatched 防止并发 pump() 重复拾取，保留完整 payload 以便启动前失败时无损回滚。
    const claimed =
      this.dispatchQueue.update(current.id, {
        pauseReason: null,
        status: DispatchQueueStatus.DISPATCHED,
        updatedAt: Date.now(),
      }) ?? current;
    this.refreshPausedRestartState();
    this.taskSync.syncSessionQueueChanged(current.sessionId);
    this.publishQueueChanged({
      sessionId: current.sessionId,
      taskId: current.taskId,
    });
    this.publishSlotsChanged();

    try {
      const input = parseDispatchPayload(current.payloadJson);
      const accepted = await this.sessionOps.startRun(current.sessionId, input);
      const finalized =
        this.dispatchQueue.update(current.id, {
          dispatchedRunId: accepted.runId,
          payloadJson: stripDispatchPayloadAttachmentData(current.payloadJson),
          updatedAt: Date.now(),
        }) ?? claimed;
      this.taskSync.syncSessionQueueChanged(current.sessionId);
      this.publishQueueChanged({
        sessionId: current.sessionId,
        taskId: current.taskId,
      });
      this.publishSlotsChanged();
      return {
        item: finalized,
        runId: accepted.runId,
        slots: this.getSlotSnapshot(),
        started: true,
      };
    } catch (error: unknown) {
      this.dispatchQueue.update(current.id, {
        dispatchedRunId: null,
        pauseReason: current.pauseReason,
        status: current.status,
        updatedAt: Date.now(),
      });
      this.refreshPausedRestartState();
      if (this.launchingTokens.get(current.sessionId) === launchToken) {
        this.launchingTokens.delete(current.sessionId);
      }
      this.directRunSessions.delete(current.sessionId);
      this.detachedRunSessions.delete(current.sessionId);
      this.taskSync.syncSessionQueueChanged(current.sessionId);
      this.publishQueueChanged({
        sessionId: current.sessionId,
        taskId: current.taskId,
      });
      this.publishSlotsChanged();
      throw error;
    } finally {
      if (this.launchingTokens.get(current.sessionId) === launchToken) {
        this.launchingTokens.delete(current.sessionId);
      }
    }
  }

  /** 记录 Run 终态事件，供 trackBackgroundTask 彻底清理后决定顺延还是失败即停。 */
  public recordRunTerminalEvent(event: HarnessEvent): void {
    if (event.type === HarnessEventType.RUN_COMPLETED) {
      this.lastRunOutcomeBySession.set(event.sessionId, "completed");
      return;
    }
    if (event.type === HarnessEventType.RUN_FAILED) {
      this.lastRunOutcomeBySession.set(event.sessionId, "failed");
      return;
    }
    if (event.type === HarnessEventType.RUN_ABORTED) {
      this.lastRunOutcomeBySession.set(event.sessionId, "aborted");
    }
  }

  /** 在 SessionService.trackBackgroundTask 彻底释放 activeSessionIds 与 activeRun 后调用。 */
  public onSessionRunFinished(sessionId: SessionId, _runId: RunId): void {
    const outcome = this.lastRunOutcomeBySession.get(sessionId) ?? "failed";
    this.lastRunOutcomeBySession.delete(sessionId);
    this.launchingTokens.delete(sessionId);

    const wasDetached = this.detachedRunSessions.delete(sessionId);
    const wasDirect = this.directRunSessions.delete(sessionId);
    const ownedTaskId = this.unregisterActiveTaskSession(sessionId);
    const currentTaskId = ownedTaskId ?? this.findTaskId(sessionId);

    if (this.isClosed) {
      if (ownedTaskId !== null) this.activeTaskIds.delete(ownedTaskId);
      return;
    }

    if (wasDetached) {
      // runNow 独立执行：全程脱离队列与 Task 槽位，结束时不顺延、不暂停其余排队项，也不增删 activeTaskIds。
      this.publishSlotsChanged();
      this.pump();
      return;
    }

    if (outcome === "completed") {
      // 无论刚结束的是 Task 槽位 Run 还是用户「直接发送」Run：
      // 只要所属 Task 当前正持有槽位，且该 Session 队首为可执行 queued 项，立即顺延启动下一条。
      if (currentTaskId !== null && this.activeTaskIds.has(currentTaskId)) {
        const head = this.getHeadPendingItem(sessionId);
        const canChain =
          head !== null &&
          head.status === DispatchQueueStatus.QUEUED &&
          (!this.queuePaused || head.priority === DispatchPriority.FORCE_NOW);
        if (canChain) {
          void this.launchQueuedTaskItem(head, { rethrow: false });
          return;
        }
      }
      const slotChanged = currentTaskId !== null && this.reconcileTaskSlotMembership(currentTaskId);
      if (wasDirect || ownedTaskId !== null || slotChanged) {
        this.publishSlotsChanged();
      }
      this.pump();
      return;
    }

    // failed / aborted：仅暂停该 Session 剩余 queued 项（prior_run_failed），不影响同 Task 其他并行 Session；
    // 所属 Task 进入待用户判定状态，继续占据槽位直到重试完成、归档或删除。
    const pausedCount = this.dispatchQueue.pauseBySession(
      sessionId,
      DispatchPauseReason.PRIOR_RUN_FAILED,
      Date.now(),
    );
    if (pausedCount > 0) {
      this.taskSync.syncSessionQueueChanged(sessionId);
      this.publishQueueChanged({ sessionId, taskId: currentTaskId });
    }
    const slotChanged = currentTaskId !== null && this.reconcileTaskSlotMembership(currentTaskId);
    if (wasDirect || ownedTaskId !== null || pausedCount > 0 || slotChanged) {
      this.publishSlotsChanged();
    }
    this.pump();
  }

  /**
   * 任务状态变更（确认完成、归档/恢复、删除、Run 事件、状态汇报、停止、关联会话）后同步槽位占用：
   * - 默认仅做「保持或释放」（allowAcquire = false），避免未持槽的 runNow / 直接发送在进入 waiting / confirmation 后反向占槽；
   * - 仅在恢复归档（allowAcquire = true）时允许未持槽且仍待用户判定的 Task 重新计入占槽；
   * - 待验收、已确认完成、归档、删除或回到 pending / queued 且无活动槽位 Run → 释放槽位并触发 pump()。
   */
  public syncTaskSlot(taskId: string, options: TaskSlotSyncOptions = {}): boolean {
    if (this.isClosed) return false;
    const changed = this.reconcileTaskSlotMembership(taskId, options);
    if (!changed) return false;
    this.publishSlotsChanged();
    if (!this.activeTaskIds.has(taskId)) {
      this.pump();
    }
    return true;
  }

  /**
   * Task 级发车：
   * 1. 已持槽 Task 若存在新的空闲可执行 Session（且未暂停或为 force_now），直接并行拉起；
   * 2. 未持槽 Task 按最早可执行队首项的 (priorityRank, createdAt) 排序；拿到槽位后将该 Task 下所有空闲可执行 Session 一起并行拉起。
   */
  public pump(): void {
    if (this.isClosed) return;
    let slotsChanged = false;
    const headsByTaskId = this.collectRunnableHeadsByTask();

    // 1. 已持槽 Task：在未超额（或存在 force_now）时拉起同 Task 下其余空闲待执行 Session。
    for (const taskId of this.activeTaskIds) {
      const heads = headsByTaskId.get(taskId);
      if (!heads || heads.length === 0) continue;
      const withinLimit = this.activeTaskIds.size <= this.getMaxConcurrentTasks();
      const eligible = withinLimit
        ? heads
        : heads.filter((head) => head.priority === DispatchPriority.FORCE_NOW);
      for (const head of eligible) {
        slotsChanged = true;
        void this.launchQueuedTaskItem(head, { rethrow: false });
      }
      headsByTaskId.delete(taskId);
    }

    // 2. 未持槽 Task：按 (bestPriorityRank ASC, bestCreatedAt ASC) 分配剩余 Task 槽位。
    const candidates: TaskPumpCandidate[] = [];
    for (const [taskId, heads] of headsByTaskId) {
      let bestPriorityRank = Number.POSITIVE_INFINITY;
      let bestCreatedAt = Number.POSITIVE_INFINITY;
      let hasForceNow = false;
      for (const head of heads) {
        const rank = PRIORITY_RANK[head.priority];
        if (
          rank < bestPriorityRank ||
          (rank === bestPriorityRank && head.createdAt < bestCreatedAt)
        ) {
          bestPriorityRank = rank;
          bestCreatedAt = head.createdAt;
        }
        if (head.priority === DispatchPriority.FORCE_NOW) hasForceNow = true;
      }
      candidates.push({
        bestCreatedAt,
        bestPriorityRank,
        hasForceNow,
        heads,
        taskId,
      });
    }
    candidates.sort(compareTaskCandidates);

    const maxTasks = this.getMaxConcurrentTasks();
    for (const candidate of candidates) {
      const hasNormalCapacity = this.activeTaskIds.size < maxTasks;
      if (!hasNormalCapacity && !candidate.hasForceNow) break;
      this.activeTaskIds.add(candidate.taskId);
      slotsChanged = true;
      const toLaunch = hasNormalCapacity
        ? candidate.heads
        : candidate.heads.filter((head) => head.priority === DispatchPriority.FORCE_NOW);
      for (const head of toLaunch) {
        void this.launchQueuedTaskItem(head, { rethrow: false });
      }
    }

    if (slotsChanged) {
      this.publishSlotsChanged();
    }
  }

  public close(): void {
    this.isClosed = true;
    this.activeTaskIds.clear();
    this.activeTaskRunsByTaskId.clear();
    this.taskIdByActiveTaskSession.clear();
    this.directRunSessions.clear();
    this.detachedRunSessions.clear();
    this.launchingTokens.clear();
    this.lastRunOutcomeBySession.clear();
  }

  // follow / steer
  private async deliverToRunningSession(
    sessionId: SessionId,
    activeRunId: RunId,
    title: string,
    input: RunUserInput,
    deliveryMode?: DispatchDeliveryMode,
  ): Promise<EnqueueOrDeliverResult> {
    if (deliveryMode === DispatchDeliveryMode.STEER) {
      await this.sessionOps.steerRun(sessionId, activeRunId, input);
      return {
        deliveryMode: DispatchDeliveryMode.STEER,
        runId: activeRunId,
        status: SessionRunDispatchStatus.DELIVERED,
        title,
      };
    }
    const queuedInput = await this.sessionOps.followUpRun(sessionId, activeRunId, input);
    return {
      deliveryMode: DispatchDeliveryMode.FOLLOW_UP,
      queuedInput,
      runId: activeRunId,
      status: SessionRunDispatchStatus.DELIVERED,
      title,
    };
  }

  private async launchDirectRun(sessionId: SessionId, input: RunUserInput): Promise<RunAccepted> {
    const launchToken = Symbol("direct-launch");
    this.launchingTokens.set(sessionId, launchToken);
    this.lastRunOutcomeBySession.delete(sessionId);
    this.directRunSessions.add(sessionId);
    this.publishSlotsChanged();
    try {
      return await this.sessionOps.startRun(sessionId, input);
    } catch (error: unknown) {
      if (this.launchingTokens.get(sessionId) === launchToken) {
        this.launchingTokens.delete(sessionId);
      }
      this.directRunSessions.delete(sessionId);
      this.publishSlotsChanged();
      this.pump();
      throw error;
    } finally {
      if (this.launchingTokens.get(sessionId) === launchToken) {
        this.launchingTokens.delete(sessionId);
      }
    }
  }

  private async launchQueuedTaskItem(
    item: DispatchQueueRecord,
    options: { rethrow: boolean },
  ): Promise<{ item: DispatchQueueRecord; runId?: RunId; started: boolean }> {
    const launchToken = Symbol("queued-launch");
    this.launchingTokens.set(item.sessionId, launchToken);
    this.lastRunOutcomeBySession.delete(item.sessionId);
    this.registerActiveTaskSession(item.taskId, item.sessionId);

    // 先标记为 dispatched 防止并发 pump() 重复拾取，但保留完整 payload 以便启动前失败时无损恢复。
    const claimed =
      this.dispatchQueue.update(item.id, {
        pauseReason: null,
        status: DispatchQueueStatus.DISPATCHED,
        updatedAt: Date.now(),
      }) ?? item;
    this.publishQueueChanged({
      sessionId: item.sessionId,
      taskId: item.taskId,
    });
    this.publishSlotsChanged();

    try {
      const input = parseDispatchPayload(item.payloadJson);
      const accepted = await this.sessionOps.startRun(item.sessionId, input);
      const finalized =
        this.dispatchQueue.update(item.id, {
          dispatchedRunId: accepted.runId,
          payloadJson: stripDispatchPayloadAttachmentData(item.payloadJson),
          updatedAt: Date.now(),
        }) ?? claimed;
      this.taskSync.syncSessionQueueChanged(item.sessionId);
      this.publishQueueChanged({
        sessionId: item.sessionId,
        taskId: item.taskId,
      });
      this.publishSlotsChanged();
      return { item: finalized, runId: accepted.runId, started: true };
    } catch (error: unknown) {
      const now = Date.now();
      const pausedSelf =
        this.dispatchQueue.update(item.id, {
          dispatchedRunId: null,
          pauseReason: DispatchPauseReason.PRIOR_RUN_FAILED,
          status: DispatchQueueStatus.PAUSED,
          updatedAt: now,
        }) ?? claimed;
      this.dispatchQueue.pauseBySession(item.sessionId, DispatchPauseReason.PRIOR_RUN_FAILED, now);
      if (this.launchingTokens.get(item.sessionId) === launchToken) {
        this.launchingTokens.delete(item.sessionId);
      }
      this.unregisterActiveTaskSession(item.sessionId);
      this.taskSync.syncSessionQueueChanged(item.sessionId);
      this.reconcileTaskSlotMembership(item.taskId);
      this.publishQueueChanged({
        sessionId: item.sessionId,
        taskId: item.taskId,
      });
      this.publishSlotsChanged();
      this.pump();
      if (options.rethrow) throw error;
      this.onBackgroundError(error, {
        itemId: item.id,
        sessionId: item.sessionId,
      });
      return { item: pausedSelf, started: false };
    } finally {
      if (this.launchingTokens.get(item.sessionId) === launchToken) {
        this.launchingTokens.delete(item.sessionId);
      }
    }
  }

  private enqueueRecord(input: {
    deliveryMode: DispatchDeliveryMode;
    handbackCount?: number;
    input: RunUserInput;
    originImMessageId?: string | null;
    priority: DispatchPriority;
    rejectedSessionIds?: readonly string[];
    sessionId: SessionId;
    source: DispatchSource;
    taskId: string;
  }): DispatchQueueRecord {
    const queued = this.dispatchQueue.enqueue({
      createdAt: Date.now(),
      deliveryMode: input.deliveryMode,
      ...(input.handbackCount === undefined ? {} : { handbackCount: input.handbackCount }),
      id: randomUUID(),
      ...(input.originImMessageId === undefined
        ? {}
        : { originImMessageId: input.originImMessageId }),
      payloadJson: serializeDispatchPayload(input.input),
      priority: input.priority,
      ...(input.rejectedSessionIds === undefined
        ? {}
        : { rejectedSessionIds: input.rejectedSessionIds }),
      sessionId: input.sessionId,
      source: input.source,
      status: DispatchQueueStatus.QUEUED,
      taskId: input.taskId,
    });
    this.taskSync.syncSessionQueueChanged(input.sessionId);
    this.publishQueueChanged({
      sessionId: input.sessionId,
      taskId: input.taskId,
    });
    this.publishSlotsChanged();
    return queued;
  }

  private requireEditableItem(itemId: string): DispatchQueueRecord {
    const item = this.dispatchQueue.find(itemId);
    if (!item) {
      throw new DispatchQueueServiceError(DispatchQueueErrorCode.NOT_FOUND, "待执行队列消息不存在");
    }
    if (item.status !== DispatchQueueStatus.QUEUED && item.status !== DispatchQueueStatus.PAUSED) {
      throw new DispatchQueueServiceError(
        DispatchQueueErrorCode.NOT_EDITABLE,
        "当前排队消息已开始执行或已取消，无法操作",
      );
    }
    return item;
  }

  private getHeadPendingItem(sessionId: SessionId): DispatchQueueRecord | null {
    const items = this.dispatchQueue.list({
      sessionId,
      statuses: PENDING_QUEUE_STATUSES,
    });
    return items[0] ?? null;
  }
  // 返回map: task : 对应task下面的session
  private collectRunnableHeadsByTask(): Map<string, DispatchQueueRecord[]> {
    const pending = this.dispatchQueue.list({
      statuses: PENDING_QUEUE_STATUSES,
    });
    const headBySession = new Map<SessionId, DispatchQueueRecord>();
    for (const item of pending) {
      if (!headBySession.has(item.sessionId)) {
        headBySession.set(item.sessionId, item);
      }
    }
    const headsByTask = new Map<string, DispatchQueueRecord[]>();
    for (const [sessionId, head] of headBySession) {
      if (head.status !== DispatchQueueStatus.QUEUED) continue;
      if (this.queuePaused && head.priority !== DispatchPriority.FORCE_NOW) continue;
      if (this.isSessionBusy(sessionId)) continue;
      const list = headsByTask.get(head.taskId);
      if (list) list.push(head);
      else headsByTask.set(head.taskId, [head]);
    }
    return headsByTask;
  }

  private restoreDecisionTaskSlots(): number {
    let added = 0;
    for (const task of this.boardTasks.list()) {
      if (this.activeTaskIds.has(task.id)) continue;
      if (this.shouldHoldTaskSlotForRecord(task)) {
        this.activeTaskIds.add(task.id);
        added += 1;
      }
    }
    return added;
  }

  private hasPriorRunFailedPausedItems(taskId: string): boolean {
    return this.dispatchQueue
      .list({ statuses: [DispatchQueueStatus.PAUSED], taskId })
      .some((item) => item.pauseReason === DispatchPauseReason.PRIOR_RUN_FAILED);
  }

  /** 已交付待验收的任务释放执行槽位，打回后的派发重新排队。 */
  private shouldHoldTaskSlotForRecord(task: BoardTaskRecord): boolean {
    if (
      task.archivedAt !== null ||
      task.status === BoardTaskStatus.COMPLETED ||
      task.status === BoardTaskStatus.CONFIRMATION
    ) {
      return false;
    }
    if (task.status === BoardTaskStatus.WAITING) {
      return true;
    }
    return this.hasPriorRunFailedPausedItems(task.id);
  }

  private shouldHoldTaskSlot(taskId: string): boolean {
    if (this.isTaskWorkerAwaitingResult?.(taskId)) return true;
    const activeSessions = this.activeTaskRunsByTaskId.get(taskId);
    if (activeSessions && activeSessions.size > 0) return true;
    const task = this.boardTasks.find(taskId);
    return task ? this.shouldHoldTaskSlotForRecord(task) : false;
  }

  private reconcileTaskSlotMembership(taskId: string, options: TaskSlotSyncOptions = {}): boolean {
    const hadSlot = this.activeTaskIds.has(taskId);
    const shouldHold = this.shouldHoldTaskSlot(taskId);
    if (hadSlot === shouldHold) return false;
    if (shouldHold) {
      if (!options.allowAcquire) return false;
      this.activeTaskIds.add(taskId);
    } else {
      this.activeTaskIds.delete(taskId);
    }
    return true;
  }

  private registerActiveTaskSession(taskId: string, sessionId: SessionId): void {
    const existing = this.activeTaskRunsByTaskId.get(taskId);
    if (existing) existing.add(sessionId);
    else this.activeTaskRunsByTaskId.set(taskId, new Set([sessionId]));
    this.taskIdByActiveTaskSession.set(sessionId, taskId);
  }

  private unregisterActiveTaskSession(sessionId: SessionId): string | null {
    const taskId = this.taskIdByActiveTaskSession.get(sessionId);
    if (taskId === undefined) return null;
    this.taskIdByActiveTaskSession.delete(sessionId);
    const sessions = this.activeTaskRunsByTaskId.get(taskId);
    if (sessions) {
      sessions.delete(sessionId);
      if (sessions.size === 0) {
        this.activeTaskRunsByTaskId.delete(taskId);
      }
    }
    return taskId;
  }

  private isSessionBusy(sessionId: SessionId): boolean {
    return this.launchingTokens.has(sessionId) || this.sessionOps.isSessionActive(sessionId);
  }

  private findTaskId(sessionId: SessionId): string | null {
    return this.taskSessions.findBySessionId(sessionId)?.taskId ?? null;
  }

  private getMaxConcurrentTasks(): number {
    return this.appSettings.getTaskCenterMaxConcurrentTasks();
  }

  private refreshPausedRestartState(): void {
    const remaining = this.dispatchQueue
      .list({ statuses: [DispatchQueueStatus.PAUSED] })
      .filter((item) => item.pauseReason === DispatchPauseReason.DAEMON_RESTARTED).length;
    this.pausedRestartCount = remaining;
  }

  private publishQueueChanged(payload: { sessionId?: string; taskId?: string | null }): void {
    this.broker.publish(TaskCenterEventType.QUEUE_CHANGED, {
      ...(payload.sessionId === undefined ? {} : { sessionId: payload.sessionId }),
      ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
      pausedRestartCount: this.pausedRestartCount,
      queuePaused: this.queuePaused,
    });
  }

  private publishSlotsChanged(): void {
    this.broker.publish(TaskCenterEventType.SLOTS_CHANGED, this.getSlotSnapshot());
  }
}
