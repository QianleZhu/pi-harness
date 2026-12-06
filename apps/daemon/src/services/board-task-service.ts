import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  type HarnessEvent,
  HarnessEventType,
  isHarnessUserMessage,
  selectActiveSessionEvents,
} from "@pi-harness/agent-runtime";
import { ApprovalPolicy, type ApprovalPolicyValue } from "@pi-harness/policy";
import {
  BoardTaskStatus,
  DispatchQueueStatus,
  type TaskAttentionKind,
  TaskCenterErrorCode,
  TaskCenterEventType,
  TaskReportOutcome,
  TaskSessionExecutionStatus,
  TaskSessionSummarySource,
  WorkspaceIsolationMode,
  WorktreeState,
} from "../schemas/board-task.js";
import type { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import type {
  BoardTaskListFilter,
  BoardTaskRecord,
  BoardTaskRepository,
} from "../storage/board-task-repository.js";
import type {
  AppSettingRepository,
  SessionRecord,
  SessionRepository,
  WorkspaceRecord,
  WorkspaceRepository,
} from "../storage/database.js";
import type {
  DispatchQueueRecord,
  DispatchQueueRepository,
} from "../storage/dispatch-queue-repository.js";
import type { SessionEventStore } from "../storage/session-event-store.js";
import type {
  TaskSessionRecord,
  TaskSessionRepository,
} from "../storage/task-session-repository.js";
import {
  type BoardTaskProgress,
  deriveRunMetrics,
  readRunFailureMessage,
  reduceBoardTaskState,
  reduceTaskSessionExecutionStatus,
} from "../utils/board-task-reducer.js";
import type {
  HumanInteractionService,
  PendingToolApproval,
  PendingUserInput,
} from "./human-interaction-service.js";

const BOARD_TASK_STATUS_ORDER = [
  BoardTaskStatus.WAITING,
  BoardTaskStatus.IN_PROGRESS,
  BoardTaskStatus.QUEUED,
  BoardTaskStatus.CONFIRMATION,
  BoardTaskStatus.PENDING,
  BoardTaskStatus.COMPLETED,
] as const;

const BOARD_TASK_STATUS_RANK = new Map<BoardTaskStatus, number>(
  BOARD_TASK_STATUS_ORDER.map((status, index) => [status, index]),
);

const BOARD_TASK_EVENT_TYPES = new Set<string>([
  HarnessEventType.RUN_FAILED,
  HarnessEventType.RUN_ABORTED,
  HarnessEventType.RUN_COMPLETED,
  HarnessEventType.TODO_UPDATED,
  HarnessEventType.PLAN_UPDATED,
  HarnessEventType.FILE_CHANGED,
]);

const ATTENTION_EVENT_TYPES = new Set<string>([
  HarnessEventType.APPROVAL_REQUESTED,
  HarnessEventType.APPROVAL_RESOLVED,
  HarnessEventType.INPUT_REQUESTED,
  HarnessEventType.INPUT_RESOLVED,
  HarnessEventType.INPUT_EXPIRED,
  HarnessEventType.RUN_AWAITING_INPUT,
]);

const LIFECYCLE_EVENT_TYPES = new Set<string>([
  HarnessEventType.RUN_STARTED,
  HarnessEventType.RUN_RESUMED,
  HarnessEventType.RUN_COMPLETED,
  HarnessEventType.RUN_FAILED,
  HarnessEventType.RUN_ABORTED,
  ...ATTENTION_EVENT_TYPES,
]);

const PENDING_QUEUE_STATUSES: readonly DispatchQueueStatus[] = [
  DispatchQueueStatus.QUEUED,
  DispatchQueueStatus.PAUSED,
];

export const BoardTaskErrorCode = {
  INVALID_INPUT: TaskCenterErrorCode.TASK_INVALID,
  NOT_FOUND: TaskCenterErrorCode.TASK_NOT_FOUND,
  RUN_CONFLICT: "BOARD_TASK_RUN_CONFLICT",
  WORKSPACE_INVALID: "WORKSPACE_INVALID",
  WORKTREE_UNMERGED: TaskCenterErrorCode.WORKTREE_UNMERGED,
} as const;

export type BoardTaskErrorCode = (typeof BoardTaskErrorCode)[keyof typeof BoardTaskErrorCode];

export class BoardTaskServiceError extends Error {
  public constructor(
    public readonly code: BoardTaskErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BoardTaskServiceError";
  }
}

export type { BoardTaskProgress };

export interface TaskSessionView {
  approvalPolicy: ApprovalPolicyValue | null;
  createdAt: number;
  effectiveApprovalPolicy: ApprovalPolicyValue;
  executionStatus: TaskSessionExecutionStatus;
  isReadOnlyHint: boolean;
  isWorkspaceRemoved: boolean;
  lastReportArtifacts: readonly string[] | null;
  lastReportOutcome: TaskReportOutcome | null;
  latestRunId: string | null;
  pendingApprovalCount: number;
  pendingInputCount: number;
  queueCount: number;
  roleLabel: string | null;
  sessionId: string;
  summary: string;
  summarySource: TaskSessionSummarySource;
  summaryUpdatedAt: number | null;
  title: string;
  updatedAt: number;
  workspaceId: string;
  workspaceName: string;
  worktreeBranch: string | null;
  worktreeState: WorktreeState;
}

export interface BoardTaskView extends BoardTaskRecord {
  currentStep: string | null;
  fileChangeCount: number;
  pendingApprovalCount: number;
  pendingInputCount: number;
  progress: BoardTaskProgress | null;
  queueCount: number;
  sessions: readonly TaskSessionView[];
  workspaceName: string;
}

export interface BoardTaskDetailView extends BoardTaskView {
  pendingApprovals: readonly PendingToolApproval[];
  pendingInputs: readonly PendingUserInput[];
  queueItems: readonly DispatchQueueRecord[];
}

export interface CreateBoardTaskInput {
  approvalPolicy?: ApprovalPolicyValue | null;
  isolationMode?: WorkspaceIsolationMode;
  isTitleLocked?: boolean;
  objective: string;
  primaryWorkspaceId?: string | null;
  title: string;
}

export interface AttachTaskSessionInput {
  isReadOnlyHint?: boolean;
  roleLabel?: string | null;
  sessionId: string;
  taskId: string;
}

export interface UpdateBoardTaskInput {
  approvalPolicy?: ApprovalPolicyValue | null;
  archived?: boolean;
  confirmDiscardWorktree?: boolean;
  isolationMode?: WorkspaceIsolationMode;
  objective?: string;
  status?: typeof BoardTaskStatus.COMPLETED;
  title?: string;
}

export interface ReopenBoardTaskInput {
  prompt: string;
  sessionId?: string;
}

export interface RetryBoardTaskInput {
  prompt?: string;
  sessionId?: string;
}

export interface StopBoardTaskInput {
  cancelQueued?: boolean;
}

export interface ReconcileBoardTaskResult {
  becameConfirmation: boolean;
  previousAttentionKind: TaskAttentionKind | null;
  previousStatus: BoardTaskStatus;
  task: BoardTaskRecord;
}

export interface RecordSessionReportInput {
  artifacts?: readonly string[] | null;
  outcome: TaskReportOutcome;
  sessionId: string;
  summary: string;
  timestamp?: number;
}

export interface TaskSessionOperations {
  deliverPrompt(input: {
    prompt: string;
    sessionId: string;
  }): Promise<{ queued?: boolean; runId?: string }>;
  isSessionActive(sessionId: string): boolean;
  stopSession(sessionId: string, runId: string | null): boolean;
}

function formatWorkspaceName(workspace: WorkspaceRecord | null): string {
  if (!workspace) return "跨项目 / 未指定";
  return workspace.name?.trim() || basename(workspace.rootPath);
}

function isUnmergedWorktree(state: WorktreeState): boolean {
  return state === WorktreeState.ACTIVE || state === WorktreeState.CONFLICT;
}

function extractUserMessagePrompt(event: HarnessEvent): string | null {
  if (event.type !== HarnessEventType.MESSAGE_COMPLETED || !isHarnessUserMessage(event.data)) {
    return null;
  }
  const display = event.data.displayText.trim();
  if (display.length > 0) return display;
  const content = event.data.content;
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const text = content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
  return text.length > 0 ? text : null;
}

export interface TaskSlotSyncOptions {
  allowAcquire?: boolean;
}

export class BoardTaskService {
  private readonly lastFailureReasonBySession = new Map<string, string>();
  private sessionOperations: TaskSessionOperations | null = null;
  private onTaskEnteredConfirmation: ((task: BoardTaskView) => void) | null = null;
  private onTaskSlotStateChanged: ((taskId: string, options?: TaskSlotSyncOptions) => void) | null =
    null;
  private isTaskWorkerActive: ((taskId: string) => boolean) | null = null;
  private onTaskWorkerStop: ((taskId: string) => Promise<boolean> | boolean) | null = null;
  private onTaskActionCardsResolve: ((taskId: string, resolution: string) => void) | null = null;
  private onTaskReopenedToWorker: ((taskId: string, prompt: string) => void) | null = null;
  private onTaskDeletedCleanup: ((taskId: string) => void) | null = null;

  public constructor(
    private readonly tasks: BoardTaskRepository,
    private readonly taskSessions: TaskSessionRepository,
    private readonly dispatchQueue: DispatchQueueRepository,
    private readonly sessions: SessionRepository,
    private readonly workspaces: WorkspaceRepository,
    private readonly appSettings: AppSettingRepository,
    private readonly eventStore: SessionEventStore,
    private readonly interactions: HumanInteractionService,
    private readonly broker: TaskCenterEventBroker,
  ) {}

  public setSessionOperations(operations: TaskSessionOperations): void {
    this.sessionOperations = operations;
  }

  public setConfirmationObserver(observer: (task: BoardTaskView) => void): void {
    this.onTaskEnteredConfirmation = observer;
  }

  public setTaskSlotStateObserver(
    observer: (taskId: string, options?: TaskSlotSyncOptions) => void,
  ): void {
    this.onTaskSlotStateChanged = observer;
  }

  public setTaskWorkerHooks(hooks: {
    isActive: (taskId: string) => boolean;
    onDeleted?: (taskId: string) => void;
    onReopened?: (taskId: string, prompt: string) => void;
    onResolveCards?: (taskId: string, resolution: string) => void;
    stop: (taskId: string) => Promise<boolean> | boolean;
  }): void {
    this.isTaskWorkerActive = hooks.isActive;
    this.onTaskWorkerStop = hooks.stop;
    this.onTaskActionCardsResolve = hooks.onResolveCards ?? null;
    this.onTaskReopenedToWorker = hooks.onReopened ?? null;
    this.onTaskDeletedCleanup = hooks.onDeleted ?? null;
  }

  public async loadViewById(taskId: string): Promise<BoardTaskView | null> {
    const task = this.tasks.find(taskId);
    if (!task) return null;
    return this.loadView(task);
  }

  public async list(filter: BoardTaskListFilter = {}): Promise<readonly BoardTaskView[]> {
    //任务
    const records = this.tasks
      .list(filter)
      .toSorted(
        (left, right) =>
          (BOARD_TASK_STATUS_RANK.get(left.status) ?? 0) -
            (BOARD_TASK_STATUS_RANK.get(right.status) ?? 0) || right.updatedAt - left.updatedAt,
      );
    if (records.length === 0) return [];
    // 所有任务对应的会话
    const allTaskSessions = this.taskSessions.listByTaskIds(records.map((task) => task.id));
    const sessionsByTaskId = new Map<string, TaskSessionRecord[]>();
    const allSessionIds: string[] = [];
    const latestRunBySession = new Map<string, Set<string>>();
    //将task与对应的sessions进行归类
    for (const link of allTaskSessions) {
      const list = sessionsByTaskId.get(link.taskId) ?? [];
      list.push(link);
      sessionsByTaskId.set(link.taskId, list);
      allSessionIds.push(link.sessionId);
      //再收集session下面最新的run
      if (link.latestRunId) {
        const run = latestRunBySession.get(link.sessionId) ?? new Set<string>();
        run.add(link.latestRunId);
        latestRunBySession.set(link.sessionId, run);
      }
    }

    const queueCounts = this.dispatchQueue.countPendingBySessionIds(allSessionIds);
    const eventsByRunId = new Map<string, readonly HarnessEvent[]>();
    for (const [sessionId, latestRunId] of latestRunBySession) {
      const loaded = await this.eventStore.loadRunEvents(
        sessionId,
        latestRunId,
        BOARD_TASK_EVENT_TYPES,
      );
      for (const [latestRunId, runEvents] of loaded) eventsByRunId.set(latestRunId, runEvents);
    }

    return records.map((task) =>
      this.buildView(
        task,
        sessionsByTaskId.get(task.id) ?? [],
        queueCounts,
        eventsByRunId,
        new Map(),
      ),
    );
  }

  public async get(taskId: string): Promise<BoardTaskDetailView> {
    const task = this.getRequired(taskId, { allowArchived: true });
    return this.buildDetailView(task);
  }

  public findBySessionId(sessionId: string): BoardTaskRecord | null {
    return this.tasks.findBySessionId(sessionId);
  }

  /** 仅供调度 Agent 内部创建 Task；用户不手动建任务，在普通会话中对话也不自动建任务。 */
  public async createTask(input: CreateBoardTaskInput): Promise<BoardTaskView> {
    const primaryWorkspaceId = input.primaryWorkspaceId ?? null;
    if (primaryWorkspaceId !== null) {
      this.assertWorkspace(primaryWorkspaceId);
    }
    const title = input.title.trim();
    if (!title) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "任务标题不能为空");
    }
    const created = this.tasks.create({
      approvalPolicy:
        input.approvalPolicy === undefined ? ApprovalPolicy.FULL_ACCESS : input.approvalPolicy,
      createdAt: Date.now(),
      id: randomUUID(),
      isolationMode: input.isolationMode ?? WorkspaceIsolationMode.AUTO,
      isTitleLocked: input.isTitleLocked ?? false,
      objective: input.objective.trim(),
      primaryWorkspaceId,
      status: BoardTaskStatus.PENDING,
      title,
    });
    const view = await this.loadView(created);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
    return view;
  }

  /**
   * 仅供调度 Agent 将新建或既有的未关联 Session 单向关联到指定 Task。
   * 关联既有 Session 时不覆写该 Session 原有的 approval_policy。
   */
  public async attachSession(input: AttachTaskSessionInput): Promise<TaskSessionRecord> {
    const task = this.getRequired(input.taskId);
    const session = this.sessions.find(input.sessionId);
    if (!session) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "要关联的会话不存在");
    }
    const now = Date.now();
    const existing = this.taskSessions.findBySessionId(input.sessionId);
    if (existing !== null) {
      if (existing.taskId !== task.id) {
        throw new BoardTaskServiceError(
          BoardTaskErrorCode.RUN_CONFLICT,
          "该会话已经关联了其他任务",
        );
      }
      if (input.roleLabel === undefined && input.isReadOnlyHint === undefined) {
        return existing;
      }
      const updated =
        this.taskSessions.update(input.sessionId, {
          ...(input.isReadOnlyHint === undefined ? {} : { isReadOnlyHint: input.isReadOnlyHint }),
          ...(input.roleLabel === undefined ? {} : { roleLabel: input.roleLabel }),
          updatedAt: now,
        }) ?? existing;
      const view = await this.loadView(this.getRequired(task.id, { allowArchived: true }));
      this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
      return updated;
    }

    const isRunning = this.sessionOperations?.isSessionActive(input.sessionId) ?? false;
    const link = this.taskSessions.create({
      createdAt: now,
      executionStatus: isRunning
        ? TaskSessionExecutionStatus.RUNNING
        : TaskSessionExecutionStatus.IDLE,
      isReadOnlyHint: input.isReadOnlyHint ?? false,
      roleLabel: input.roleLabel ?? null,
      sessionId: input.sessionId,
      taskId: task.id,
    });
    if (task.primaryWorkspaceId === null || (isRunning && task.completedAt !== null)) {
      this.tasks.update(task.id, {
        ...(isRunning ? { completedAt: null } : {}),
        ...(task.primaryWorkspaceId === null ? { primaryWorkspaceId: session.workspaceId } : {}),
        updatedAt: now,
      });
    }
    const reconciled = this.reconcileTask(task.id, now);
    this.onTaskSlotStateChanged?.(task.id);
    const view = await this.loadView(reconciled.task);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
    return link;
  }

  /**
   * 当任意 Session 启动新 Run 时调用：
   * - 未关联 Task 的独立会话直接忽略，绝不自动创建或关联 Task；
   * - 已关联 Task 的会话同步更新 latest_run_id 与归约该 Task 状态（支持在 /$chatId 深聊联动）。
   */
  public recordSessionRunStarted(sessionId: string, runId: string): BoardTaskRecord | null {
    const existingLink = this.taskSessions.findBySessionId(sessionId);
    if (existingLink === null) return null;
    const existingTask = this.tasks.find(existingLink.taskId);
    if (!existingTask) return null;

    const now = Date.now();
    this.lastFailureReasonBySession.delete(sessionId);
    this.taskSessions.update(sessionId, {
      executionStatus: TaskSessionExecutionStatus.RUNNING,
      lastReportOutcome: null,
      latestRunId: runId,
      updatedAt: now,
    });
    if (existingTask.completedAt !== null) {
      this.tasks.update(existingTask.id, { completedAt: null, updatedAt: now });
    }
    const reconciled = this.reconcileTask(existingTask.id, now, {
      runningOverrides: new Map([[sessionId, true]]),
    });
    this.publishTaskUpsertedAsync(reconciled.task);
    return reconciled.task;
  }

  public delete(taskId: string, options: { confirmDiscardWorktree?: boolean } = {}): void {
    this.getRequired(taskId, { allowArchived: true });
    if (!options.confirmDiscardWorktree) {
      this.assertNoUnmergedWorktrees(taskId);
    }
    if (!this.tasks.delete(taskId)) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.NOT_FOUND, "看板任务不存在");
    }
    this.onTaskActionCardsResolve?.(taskId, "deleted");
    this.onTaskDeletedCleanup?.(taskId);
    this.onTaskSlotStateChanged?.(taskId);
    this.broker.publish(TaskCenterEventType.TASK_REMOVED, { taskId });
  }

  public async update(taskId: string, input: UpdateBoardTaskInput): Promise<BoardTaskView> {
    const isUnarchiving = input.archived === false;
    const current = this.getRequired(taskId, { allowArchived: isUnarchiving });
    if (current.archivedAt !== null && !isUnarchiving) {
      throw new BoardTaskServiceError(
        BoardTaskErrorCode.INVALID_INPUT,
        "已归档任务需先恢复后再修改",
      );
    }

    const title = input.title?.trim();
    if (input.title !== undefined && !title) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "任务标题不能为空");
    }

    if (
      input.status === BoardTaskStatus.COMPLETED &&
      current.status !== BoardTaskStatus.CONFIRMATION &&
      current.status !== BoardTaskStatus.COMPLETED
    ) {
      throw new BoardTaskServiceError(
        BoardTaskErrorCode.INVALID_INPUT,
        "只有待确认任务可以确认完成",
      );
    }

    if (input.archived === true && !input.confirmDiscardWorktree) {
      this.assertNoUnmergedWorktrees(taskId);
    }

    const now = Date.now();
    const links = this.taskSessions.listByTaskId(taskId);

    if (input.status === BoardTaskStatus.COMPLETED) {
      for (const link of links) {
        if (
          link.executionStatus === TaskSessionExecutionStatus.READY ||
          link.lastReportOutcome === TaskReportOutcome.READY
        ) {
          this.taskSessions.update(link.sessionId, {
            executionStatus: TaskSessionExecutionStatus.IDLE,
            lastReportOutcome: null,
            updatedAt: now,
          });
        }
      }
    }

    const nextStatus = input.status ?? current.status;
    const updated = this.tasks.update(taskId, {
      ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
      ...(input.archived === undefined ? {} : { archivedAt: input.archived ? now : null }),
      ...(input.status === BoardTaskStatus.COMPLETED
        ? {
            attentionKind: null,
            attentionReason: null,
            completedAt: current.completedAt ?? now,
          }
        : {}),
      ...(input.isolationMode === undefined ? {} : { isolationMode: input.isolationMode }),
      ...(input.objective === undefined ? {} : { objective: input.objective.trim() }),
      status: nextStatus,
      ...(title === undefined ? {} : { isTitleLocked: true, title }),
      updatedAt: now,
    });
    if (!updated) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.NOT_FOUND, "看板任务不存在");
    }

    if (input.approvalPolicy !== undefined) {
      for (const link of links) {
        const session = this.sessions.find(link.sessionId);
        if (!session || session.approvalPolicy === input.approvalPolicy) continue;
        this.sessions.updateApprovalPolicy(link.sessionId, input.approvalPolicy, now);
      }
    }

    if (input.status === BoardTaskStatus.COMPLETED || input.archived === true) {
      this.onTaskActionCardsResolve?.(
        taskId,
        input.status === BoardTaskStatus.COMPLETED ? "completed" : "archived",
      );
    }
    if (input.status !== undefined || input.archived !== undefined) {
      this.onTaskSlotStateChanged?.(taskId, {
        allowAcquire: input.archived === false,
      });
    }
    const view = await this.loadView(updated);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
    return view;
  }

  public async reopen(taskId: string, input: ReopenBoardTaskInput): Promise<BoardTaskDetailView> {
    const task = this.getRequired(taskId);
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "打回修改说明不能为空");
    }
    if (!this.sessionOperations) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "当前无法重新打开任务");
    }
    const target = this.pickTargetSession(task.id, input.sessionId);
    const now = Date.now();
    this.taskSessions.update(target.sessionId, {
      lastReportOutcome: null,
      updatedAt: now,
    });
    this.tasks.update(task.id, {
      completedAt: null,
      updatedAt: now,
    });
    this.onTaskActionCardsResolve?.(task.id, "reopened");
    if (input.sessionId === undefined && this.onTaskReopenedToWorker !== null) {
      this.onTaskReopenedToWorker(task.id, prompt);
    } else {
      await this.sessionOperations.deliverPrompt({
        prompt,
        sessionId: target.sessionId,
      });
    }
    const refreshed = this.getRequired(task.id, { allowArchived: true });
    const detail = await this.buildDetailView(refreshed);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, this.stripDetailFields(detail));
    return detail;
  }

  public async retry(
    taskId: string,
    input: RetryBoardTaskInput = {},
  ): Promise<BoardTaskDetailView> {
    const task = this.getRequired(taskId);
    if (!this.sessionOperations) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "当前无法重试任务");
    }
    const target = this.pickTargetSession(task.id, input.sessionId, true);
    let prompt = input.prompt?.trim() ?? "";
    if (!prompt) {
      const snapshot = await this.eventStore.load(target.sessionId);
      const activeEvents = selectActiveSessionEvents(snapshot.events);
      for (let index = activeEvents.length - 1; index >= 0; index -= 1) {
        const candidate = activeEvents[index];
        if (!candidate) continue;
        const extracted = extractUserMessagePrompt(candidate);
        if (extracted) {
          prompt = extracted;
          break;
        }
      }
    }
    if (!prompt) {
      prompt = task.objective.trim() || task.title.trim();
    }
    if (!prompt) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "缺少可重试的任务指令");
    }
    this.lastFailureReasonBySession.delete(target.sessionId);
    const now = Date.now();
    this.taskSessions.update(target.sessionId, {
      lastReportOutcome: null,
      updatedAt: now,
    });
    this.tasks.update(task.id, {
      completedAt: null,
      updatedAt: now,
    });
    this.onTaskActionCardsResolve?.(task.id, "reopened");
    if (input.sessionId === undefined && this.onTaskReopenedToWorker !== null) {
      this.onTaskReopenedToWorker(task.id, prompt);
    } else {
      await this.sessionOperations.deliverPrompt({
        prompt,
        sessionId: target.sessionId,
      });
    }
    const refreshed = this.getRequired(task.id, { allowArchived: true });
    const detail = await this.buildDetailView(refreshed);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, this.stripDetailFields(detail));
    return detail;
  }

  public async stop(taskId: string, input: StopBoardTaskInput = {}): Promise<BoardTaskDetailView> {
    const task = this.getRequired(taskId);
    await this.onTaskWorkerStop?.(task.id);
    const links = this.taskSessions.listByTaskId(task.id);
    const now = Date.now();
    let cancelledCount = 0;
    for (const link of links) {
      if (this.sessionOperations?.isSessionActive(link.sessionId)) {
        this.sessionOperations.stopSession(link.sessionId, link.latestRunId);
      }
      if (input.cancelQueued) {
        cancelledCount += this.dispatchQueue.cancelPendingBySession(link.sessionId, now);
      }
    }
    if (cancelledCount > 0) {
      this.broker.publish(TaskCenterEventType.QUEUE_CHANGED, {
        taskId: task.id,
      });
    }
    const reconciled = this.reconcileTask(task.id, now);
    this.onTaskSlotStateChanged?.(task.id);
    const detail = await this.buildDetailView(reconciled.task);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, this.stripDetailFields(detail));
    return detail;
  }

  /** 队列状态变更后若会话已关联 Task，则重新归约并广播 task.upserted。 */
  public syncSessionQueueChanged(sessionId: string): BoardTaskRecord | null {
    const link = this.taskSessions.findBySessionId(sessionId);
    if (!link) return null;
    const task = this.tasks.find(link.taskId);
    if (!task) return null;
    const reconciled = this.reconcileTask(task.id, Date.now());
    this.publishTaskUpsertedAsync(reconciled.task);
    return reconciled.task;
  }

  /** 已关联会话自动生成标题后，若任务标题未锁定则同步更新。 */
  public syncGeneratedSessionTitle(sessionId: string, title: string): BoardTaskRecord | null {
    const normalized = title.trim();
    if (!normalized) return null;
    const link = this.taskSessions.findBySessionId(sessionId);
    if (!link) return null;
    const task = this.tasks.find(link.taskId);
    if (!task || task.archivedAt !== null || task.isTitleLocked) return null;
    if (task.title === normalized) return task;
    const updated = this.tasks.update(task.id, {
      title: normalized,
      updatedAt: Date.now(),
    });
    if (updated) {
      this.publishTaskUpsertedAsync(updated);
    }
    return updated;
  }

  /** 单会话修改 approval_policy 后，若已关联单会话 Task 则同步任务档位并广播 task.upserted。 */
  public async syncSessionApprovalPolicy(
    sessionId: string,
    approvalPolicy: ApprovalPolicyValue | null,
  ): Promise<BoardTaskRecord | null> {
    const link = this.taskSessions.findBySessionId(sessionId);
    if (!link) return null;
    const task = this.tasks.find(link.taskId);
    if (!task) return null;
    const links = this.taskSessions.listByTaskId(task.id);
    const updated =
      links.length === 1 && task.approvalPolicy !== approvalPolicy
        ? (this.tasks.update(task.id, {
            approvalPolicy,
            updatedAt: Date.now(),
          }) ?? task)
        : task;
    const view = await this.loadView(updated);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
    return updated;
  }

  /** 记录任务会话的结构化状态汇报，并触发整任务状态归约与多会话收束判定。 */
  public async recordSessionReport(
    input: RecordSessionReportInput,
  ): Promise<ReconcileBoardTaskResult | null> {
    const link = this.taskSessions.findBySessionId(input.sessionId);
    if (!link) return null;
    const timestamp = input.timestamp ?? Date.now();
    const executionStatus =
      input.outcome === TaskReportOutcome.READY
        ? TaskSessionExecutionStatus.READY
        : input.outcome === TaskReportOutcome.BLOCKED
          ? TaskSessionExecutionStatus.BLOCKED
          : TaskSessionExecutionStatus.WAITING;
    this.taskSessions.update(input.sessionId, {
      executionStatus,
      ...(input.artifacts === undefined ? {} : { lastReportArtifacts: input.artifacts }),
      lastReportOutcome: input.outcome,
      summary: input.summary.trim(),
      summarySource: TaskSessionSummarySource.REPORT,
      summaryUpdatedAt: timestamp,
      updatedAt: timestamp,
    });
    const reconciled = this.reconcileTask(link.taskId, timestamp);
    if (reconciled.task.status !== reconciled.previousStatus) {
      this.onTaskSlotStateChanged?.(link.taskId);
    }
    const view = await this.loadView(reconciled.task);
    this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
    if (reconciled.becameConfirmation) {
      this.onTaskEnteredConfirmation?.(view);
    }
    return reconciled;
  }

  /** 按当前 live 审批/提问、运行态、队列与持久化终态确定性归约单个任务。 */
  public reconcileTask(
    taskId: string,
    timestamp = Date.now(),
    options: { runningOverrides?: ReadonlyMap<string, boolean> } = {},
  ): ReconcileBoardTaskResult {
    const current = this.tasks.find(taskId);
    if (!current) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.NOT_FOUND, "看板任务不存在");
    }
    const links = this.taskSessions.listByTaskId(taskId);
    const queueCounts = this.dispatchQueue.countPendingBySessionIds(
      links.map((link) => link.sessionId),
    );
    const sessionStates = links.map((link) => {
      const pendingApprovals = this.interactions.listPendingApprovals({
        sessionId: link.sessionId,
      });
      const pendingInputs = this.interactions.listPendingInputs({
        sessionId: link.sessionId,
      });
      const isRunning =
        options.runningOverrides?.get(link.sessionId) ??
        this.sessionOperations?.isSessionActive(link.sessionId) ??
        link.executionStatus === TaskSessionExecutionStatus.RUNNING;
      const pendingQueueCount = queueCounts.get(link.sessionId) ?? 0;
      const nextSessionStatus = reduceTaskSessionExecutionStatus({
        isRunning,
        lastReportOutcome: link.lastReportOutcome,
        pendingApprovalCount: pendingApprovals.length,
        pendingInputCount: pendingInputs.length,
        pendingQueueCount,
        persistedStatus: link.executionStatus,
      });
      if (nextSessionStatus !== link.executionStatus) {
        this.taskSessions.update(link.sessionId, {
          executionStatus: nextSessionStatus,
          updatedAt: timestamp,
        });
      }
      return {
        executionStatus: nextSessionStatus,
        failureReason: this.lastFailureReasonBySession.get(link.sessionId) ?? null,
        pendingApprovals,
        pendingInputs,
        sessionId: link.sessionId,
        summary: link.summary,
      };
    });

    const reduced = reduceBoardTaskState({
      completedAt: current.completedAt,
      currentStatus: current.status,
      isWorkerActive: this.isTaskWorkerActive?.(taskId) ?? false,
      sessions: sessionStates,
    });

    const nextCompletedAt =
      reduced.status === BoardTaskStatus.COMPLETED ? (current.completedAt ?? timestamp) : null;
    const changed =
      reduced.status !== current.status ||
      reduced.attentionKind !== current.attentionKind ||
      reduced.attentionReason !== current.attentionReason ||
      nextCompletedAt !== current.completedAt;

    const updated = changed
      ? (this.tasks.update(current.id, {
          attentionKind: reduced.attentionKind,
          attentionReason: reduced.attentionReason,
          completedAt: nextCompletedAt,
          status: reduced.status,
          updatedAt: timestamp,
        }) ?? current)
      : current;

    return {
      becameConfirmation:
        current.status !== BoardTaskStatus.CONFIRMATION &&
        updated.status === BoardTaskStatus.CONFIRMATION,
      previousAttentionKind: current.attentionKind,
      previousStatus: current.status,
      task: updated,
    };
  }

  public async handleEvent(event: HarnessEvent): Promise<void> {
    if (
      !LIFECYCLE_EVENT_TYPES.has(event.type) &&
      event.type !== HarnessEventType.TODO_UPDATED &&
      event.type !== HarnessEventType.PLAN_UPDATED &&
      event.type !== HarnessEventType.FILE_CHANGED
    ) {
      return;
    }

    const link =
      this.taskSessions.findBySessionId(event.sessionId) ??
      (event.runId ? this.taskSessions.findByRunId(event.runId) : null);
    if (!link) return;

    if (
      event.type === HarnessEventType.TODO_UPDATED ||
      event.type === HarnessEventType.PLAN_UPDATED ||
      event.type === HarnessEventType.FILE_CHANGED
    ) {
      const task = this.tasks.find(link.taskId);
      if (!task) return;
      const view = await this.loadView(task);
      this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view, event.timestamp);
      return;
    }

    const runningOverrides = new Map<string, boolean>();
    if (event.type === HarnessEventType.RUN_STARTED) {
      this.lastFailureReasonBySession.delete(link.sessionId);
      this.taskSessions.update(link.sessionId, {
        executionStatus: TaskSessionExecutionStatus.RUNNING,
        lastReportOutcome: null,
        ...(event.runId === undefined ? {} : { latestRunId: event.runId }),
        updatedAt: event.timestamp,
      });
      runningOverrides.set(link.sessionId, true);
    } else if (event.type === HarnessEventType.RUN_RESUMED) {
      runningOverrides.set(link.sessionId, true);
    } else if (event.type === HarnessEventType.RUN_COMPLETED) {
      this.lastFailureReasonBySession.delete(link.sessionId);
      const terminalStatus =
        link.lastReportOutcome === TaskReportOutcome.BLOCKED
          ? TaskSessionExecutionStatus.BLOCKED
          : link.lastReportOutcome === TaskReportOutcome.WAITING
            ? TaskSessionExecutionStatus.WAITING
            : TaskSessionExecutionStatus.READY;
      this.taskSessions.update(link.sessionId, {
        executionStatus: terminalStatus,
        updatedAt: event.timestamp,
      });
      runningOverrides.set(link.sessionId, false);
    } else if (event.type === HarnessEventType.RUN_FAILED) {
      const reason = readRunFailureMessage(event.data);
      if (reason) this.lastFailureReasonBySession.set(link.sessionId, reason);
      this.taskSessions.update(link.sessionId, {
        executionStatus: TaskSessionExecutionStatus.FAILED,
        lastReportOutcome: null,
        updatedAt: event.timestamp,
      });
      runningOverrides.set(link.sessionId, false);
    } else if (event.type === HarnessEventType.RUN_ABORTED) {
      const reason = readRunFailureMessage(event.data);
      if (reason) this.lastFailureReasonBySession.set(link.sessionId, reason);
      this.taskSessions.update(link.sessionId, {
        executionStatus: TaskSessionExecutionStatus.ABORTED,
        lastReportOutcome: null,
        updatedAt: event.timestamp,
      });
      runningOverrides.set(link.sessionId, false);
    }

    const reconciled = this.reconcileTask(link.taskId, event.timestamp, {
      runningOverrides,
    });
    const view = await this.loadView(reconciled.task, runningOverrides);

    const isAttentionEvent = ATTENTION_EVENT_TYPES.has(event.type);
    const stateChanged =
      reconciled.task.status !== reconciled.previousStatus ||
      reconciled.task.attentionKind !== reconciled.previousAttentionKind;

    if (isAttentionEvent || stateChanged) {
      this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view, event.timestamp);
    }
    if (stateChanged) {
      this.onTaskSlotStateChanged?.(link.taskId);
    }
    if (isAttentionEvent || reconciled.task.attentionKind !== reconciled.previousAttentionKind) {
      this.broker.publish(
        TaskCenterEventType.ATTENTION_CHANGED,
        {
          attentionKind: view.attentionKind,
          attentionReason: view.attentionReason,
          pendingApprovalCount: view.pendingApprovalCount,
          pendingInputCount: view.pendingInputCount,
          ...(event.runId === undefined ? {} : { runId: event.runId }),
          sessionId: link.sessionId,
          status: view.status,
          taskId: view.id,
        },
        event.timestamp,
      );
    }
    if (reconciled.becameConfirmation) {
      this.onTaskEnteredConfirmation?.(view);
    }
  }

  private assertWorkspace(workspaceId: string): void {
    const workspace = this.workspaces.find(workspaceId);
    if (!workspace || workspace.removedAt !== null) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.WORKSPACE_INVALID, "Workspace 不存在");
    }
  }

  private assertNoUnmergedWorktrees(taskId: string): void {
    const links = this.taskSessions.listByTaskId(taskId);
    for (const link of links) {
      const session = this.sessions.find(link.sessionId);
      if (session && isUnmergedWorktree(session.worktreeState)) {
        throw new BoardTaskServiceError(
          BoardTaskErrorCode.WORKTREE_UNMERGED,
          "任务包含尚未合并的 Git Worktree 分支，请确认后再继续",
        );
      }
    }
  }

  private getRequired(taskId: string, options: { allowArchived?: boolean } = {}): BoardTaskRecord {
    const task = this.tasks.find(taskId);
    if (!task || (!options.allowArchived && task.archivedAt !== null)) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.NOT_FOUND, "看板任务不存在");
    }
    return task;
  }

  private pickTargetSession(
    taskId: string,
    requestedSessionId?: string,
    preferAbnormal = false,
  ): TaskSessionRecord {
    const links = this.taskSessions.listByTaskId(taskId);
    if (links.length === 0) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "该任务尚未关联任何会话");
    }
    if (requestedSessionId !== undefined) {
      const matched = links.find((link) => link.sessionId === requestedSessionId);
      if (!matched) {
        throw new BoardTaskServiceError(
          BoardTaskErrorCode.INVALID_INPUT,
          "指定的会话不属于当前任务",
        );
      }
      this.assertSessionWorkspaceActive(matched.sessionId);
      return matched;
    }
    const activeLinks = links.filter((link) => this.isSessionWorkspaceActive(link.sessionId));
    if (activeLinks.length === 0) {
      throw new BoardTaskServiceError(
        BoardTaskErrorCode.WORKSPACE_INVALID,
        "任务关联的 Workspace 已移除",
      );
    }
    if (preferAbnormal) {
      const abnormal = activeLinks.find(
        (link) =>
          link.executionStatus === TaskSessionExecutionStatus.FAILED ||
          link.executionStatus === TaskSessionExecutionStatus.ABORTED ||
          link.executionStatus === TaskSessionExecutionStatus.BLOCKED,
      );
      if (abnormal) return abnormal;
    }
    const latest = activeLinks[0];
    if (!latest) {
      throw new BoardTaskServiceError(BoardTaskErrorCode.INVALID_INPUT, "该任务尚未关联任何会话");
    }
    return latest;
  }

  private isSessionWorkspaceActive(sessionId: string): boolean {
    const session = this.sessions.find(sessionId);
    if (!session) return false;
    const workspace = this.workspaces.find(session.workspaceId);
    return workspace !== null && workspace.removedAt === null;
  }

  private assertSessionWorkspaceActive(sessionId: string): void {
    if (!this.isSessionWorkspaceActive(sessionId)) {
      throw new BoardTaskServiceError(
        BoardTaskErrorCode.WORKSPACE_INVALID,
        "会话所属 Workspace 已移除",
      );
    }
  }

  private publishTaskUpsertedAsync(task: BoardTaskRecord): void {
    void this.loadView(task)
      .then((view) => {
        this.broker.publish(TaskCenterEventType.TASK_UPSERTED, view);
      })
      .catch(() => {
        // 避免后台广播失败产生未捕获拒绝；下次快照或状态变更会自动对齐。
      });
  }

  private stripDetailFields(detail: BoardTaskDetailView): BoardTaskView {
    const {
      pendingApprovals: _approvals,
      pendingInputs: _inputs,
      queueItems: _queueItems,
      ...view
    } = detail;
    return view;
  }

  private async loadView(
    task: BoardTaskRecord,
    runningOverrides: ReadonlyMap<string, boolean> = new Map(),
  ): Promise<BoardTaskView> {
    const links = this.taskSessions.listByTaskId(task.id);
    const sessionIds = links.map((link) => link.sessionId);
    const queueCounts = this.dispatchQueue.countPendingBySessionIds(sessionIds);
    const eventsByRunId = new Map<string, readonly HarnessEvent[]>();
    for (const link of links) {
      if (!link.latestRunId) continue;
      const loaded = await this.eventStore.loadRunEvents(
        link.sessionId,
        new Set([link.latestRunId]),
        BOARD_TASK_EVENT_TYPES,
      );
      for (const [runId, runEvents] of loaded) eventsByRunId.set(runId, runEvents);
    }
    return this.buildView(task, links, queueCounts, eventsByRunId, runningOverrides);
  }

  private async buildDetailView(task: BoardTaskRecord): Promise<BoardTaskDetailView> {
    const links = this.taskSessions.listByTaskId(task.id);
    const sessionIds = links.map((link) => link.sessionId);
    const queueItems = this.dispatchQueue.listBySessionIds(sessionIds, PENDING_QUEUE_STATUSES);
    const queueCounts = new Map<string, number>();
    for (const item of queueItems) {
      queueCounts.set(item.sessionId, (queueCounts.get(item.sessionId) ?? 0) + 1);
    }
    const eventsByRunId = new Map<string, readonly HarnessEvent[]>();
    for (const link of links) {
      if (!link.latestRunId) continue;
      const loaded = await this.eventStore.loadRunEvents(
        link.sessionId,
        new Set([link.latestRunId]),
        BOARD_TASK_EVENT_TYPES,
      );
      for (const [runId, runEvents] of loaded) eventsByRunId.set(runId, runEvents);
    }
    const view = this.buildView(task, links, queueCounts, eventsByRunId, new Map());
    const pendingApprovals = sessionIds.flatMap((sessionId) =>
      this.interactions.listPendingApprovals({ sessionId }),
    );
    const pendingInputs = sessionIds.flatMap((sessionId) =>
      this.interactions.listPendingInputs({ sessionId }),
    );
    return {
      ...view,
      pendingApprovals,
      pendingInputs,
      queueItems,
    };
  }

  private buildView(
    task: BoardTaskRecord,
    links: readonly TaskSessionRecord[],
    queueCounts: ReadonlyMap<string, number>,
    eventsByRunId: ReadonlyMap<string, readonly HarnessEvent[]>,
    runningOverrides: ReadonlyMap<string, boolean>,
  ): BoardTaskView {
    const globalApprovalPolicy = this.appSettings.getApprovalPolicy();
    const sessionViews: TaskSessionView[] = [];
    const filePaths = new Set<string>();
    let currentStep: string | null = null;
    let progressCompleted = 0;
    let progressTotal = 0;
    let hasProgress = false;
    let totalPendingApprovals = 0;
    let totalPendingInputs = 0;
    let totalQueueCount = 0;
    const reductionStates = [];

    for (const link of links) {
      const session: SessionRecord | null = this.sessions.find(link.sessionId);
      if (!session) continue;
      const workspace = this.workspaces.find(session.workspaceId);
      const pendingApprovals = this.interactions.listPendingApprovals({
        sessionId: link.sessionId,
      });
      const pendingInputs = this.interactions.listPendingInputs({
        sessionId: link.sessionId,
      });
      const queueCount = queueCounts.get(link.sessionId) ?? 0;
      const isRunning =
        runningOverrides.get(link.sessionId) ??
        this.sessionOperations?.isSessionActive(link.sessionId) ??
        link.executionStatus === TaskSessionExecutionStatus.RUNNING;
      const executionStatus = reduceTaskSessionExecutionStatus({
        isRunning,
        lastReportOutcome: link.lastReportOutcome,
        pendingApprovalCount: pendingApprovals.length,
        pendingInputCount: pendingInputs.length,
        pendingQueueCount: queueCount,
        persistedStatus: link.executionStatus,
      });
      const runEvents = link.latestRunId ? (eventsByRunId.get(link.latestRunId) ?? []) : [];
      const metrics = link.latestRunId ? deriveRunMetrics(runEvents, link.latestRunId) : null;
      if (metrics) {
        if (currentStep === null && metrics.currentStep !== null) {
          currentStep = metrics.currentStep;
        }
        if (metrics.progress !== null) {
          hasProgress = true;
          progressCompleted += metrics.progress.completed;
          progressTotal += metrics.progress.total;
        }
        for (const path of metrics.filePaths) {
          filePaths.add(`${session.workspaceId}:${path}`);
        }
      }

      totalPendingApprovals += pendingApprovals.length;
      totalPendingInputs += pendingInputs.length;
      totalQueueCount += queueCount;

      reductionStates.push({
        executionStatus,
        failureReason:
          this.lastFailureReasonBySession.get(link.sessionId) ?? metrics?.failureMessage ?? null,
        pendingApprovals,
        pendingInputs,
        sessionId: link.sessionId,
        summary: link.summary,
      });

      sessionViews.push({
        approvalPolicy: session.approvalPolicy,
        createdAt: link.createdAt,
        effectiveApprovalPolicy: session.approvalPolicy ?? globalApprovalPolicy,
        executionStatus,
        isReadOnlyHint: link.isReadOnlyHint,
        isWorkspaceRemoved: workspace === null || workspace.removedAt !== null,
        lastReportArtifacts: link.lastReportArtifacts,
        lastReportOutcome: link.lastReportOutcome,
        latestRunId: link.latestRunId,
        pendingApprovalCount: pendingApprovals.length,
        pendingInputCount: pendingInputs.length,
        queueCount,
        roleLabel: link.roleLabel,
        sessionId: link.sessionId,
        summary: link.summary,
        summarySource: link.summarySource,
        summaryUpdatedAt: link.summaryUpdatedAt,
        title: session.title,
        updatedAt: link.updatedAt,
        workspaceId: session.workspaceId,
        workspaceName: formatWorkspaceName(workspace),
        worktreeBranch: session.worktreeBranch,
        worktreeState: session.worktreeState,
      });
    }

    const reduced = reduceBoardTaskState({
      completedAt: task.completedAt,
      currentStatus: task.status,
      sessions: reductionStates,
    });
    const primaryWorkspace =
      task.primaryWorkspaceId === null ? null : this.workspaces.find(task.primaryWorkspaceId);
    const activeWorkspaceNames = [
      ...new Set(
        sessionViews.filter((item) => !item.isWorkspaceRemoved).map((item) => item.workspaceName),
      ),
    ];
    const workspaceName =
      primaryWorkspace && primaryWorkspace.removedAt === null
        ? formatWorkspaceName(primaryWorkspace)
        : (activeWorkspaceNames[0] ?? formatWorkspaceName(primaryWorkspace));

    return {
      ...task,
      attentionKind: reduced.attentionKind,
      attentionReason: reduced.attentionReason,
      currentStep,
      fileChangeCount: filePaths.size,
      pendingApprovalCount: totalPendingApprovals,
      pendingInputCount: totalPendingInputs,
      progress: hasProgress ? { completed: progressCompleted, total: progressTotal } : null,
      queueCount: totalQueueCount,
      sessions: sessionViews,
      status: reduced.status,
      workspaceName,
    };
  }
}
