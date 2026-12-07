import {
  type FileChangedData,
  type HarnessEvent,
  HarnessEventType,
  type RunFailureData,
  UserInputRequestKind,
} from "@pi-harness/agent-runtime";
import {
  isPlanUpdatedData,
  isTodoUpdatedData,
  PlanStepStatus,
  TodoStatus,
} from "@pi-harness/tools";
import { isPlainObject } from "es-toolkit";
import {
  BoardTaskStatus,
  TaskAttentionKind,
  TaskReportOutcome,
  TaskSessionExecutionStatus,
} from "../schemas/board-task.js";
import { TaskRunTerminalStatus } from "../schemas/task-worker.js";
import type {
  PendingToolApproval,
  PendingUserInput,
} from "../services/human-interaction-service.js";

export interface BoardTaskProgress {
  completed: number;
  total: number;
}

export interface ReduceTaskSessionStatusInput {
  isRunning: boolean;
  lastReportOutcome: TaskReportOutcome | null;
  pendingApprovalCount: number;
  pendingInputCount: number;
  pendingQueueCount: number;
  persistedStatus: TaskSessionExecutionStatus;
  terminalStatus?: TaskRunTerminalStatus;
}

export interface TaskSessionReductionState {
  executionStatus: TaskSessionExecutionStatus;
  failureReason?: string | null;
  isUserPaused?: boolean;
  pendingApprovals: readonly PendingToolApproval[];
  pendingInputs: readonly PendingUserInput[];
  sessionId: string;
  summary: string;
}

export interface ReducedBoardTaskState {
  attentionKind: TaskAttentionKind | null;
  attentionReason: string | null;
  status: BoardTaskStatus;
}

export interface DerivedRunMetrics {
  currentStep: string | null;
  failureMessage: string | null;
  filePaths: ReadonlySet<string>;
  progress: BoardTaskProgress | null;
  terminalStatus?: TaskRunTerminalStatus;
}

/** 单 Session execution_status 确定性归约（按技术方案 4.3 优先级）。 */
export function reduceTaskSessionExecutionStatus(
  input: ReduceTaskSessionStatusInput,
): TaskSessionExecutionStatus {
  if (input.pendingApprovalCount > 0 || input.pendingInputCount > 0) {
    return TaskSessionExecutionStatus.WAITING;
  }
  // 运行时清理可能晚于终态事件，已结束的同一轮不能回退为运行中。
  if (input.isRunning && input.terminalStatus === undefined) {
    return TaskSessionExecutionStatus.RUNNING;
  }
  if (
    input.terminalStatus === TaskRunTerminalStatus.FAILED ||
    (input.terminalStatus === undefined && input.persistedStatus === TaskSessionExecutionStatus.FAILED)
  ) {
    return TaskSessionExecutionStatus.FAILED;
  }
  if (
    input.terminalStatus === TaskRunTerminalStatus.ABORTED ||
    (input.terminalStatus === undefined && input.persistedStatus === TaskSessionExecutionStatus.ABORTED)
  ) {
    return TaskSessionExecutionStatus.ABORTED;
  }
  if (input.pendingQueueCount > 0) {
    return TaskSessionExecutionStatus.QUEUED;
  }
  if (
    input.lastReportOutcome === TaskReportOutcome.BLOCKED ||
    input.persistedStatus === TaskSessionExecutionStatus.BLOCKED
  ) {
    return TaskSessionExecutionStatus.BLOCKED;
  }
  if (
    input.lastReportOutcome === TaskReportOutcome.READY ||
    input.persistedStatus === TaskSessionExecutionStatus.READY
  ) {
    return TaskSessionExecutionStatus.READY;
  }
  if (
    input.lastReportOutcome === TaskReportOutcome.WAITING ||
    (input.terminalStatus === undefined &&
      input.persistedStatus === TaskSessionExecutionStatus.WAITING)
  ) {
    return TaskSessionExecutionStatus.WAITING;
  }
  return input.terminalStatus === TaskRunTerminalStatus.COMPLETED
    ? TaskSessionExecutionStatus.READY
    : TaskSessionExecutionStatus.IDLE;
}

/** 整 Task status 与 attention_kind 确定性归约（跨全部关联 task_sessions）。 */
export function reduceBoardTaskState(input: {
  completedAt: number | null;
  currentStatus: BoardTaskStatus;
  isWorkerActive?: boolean;
  sessions: readonly TaskSessionReductionState[];
}): ReducedBoardTaskState {
  const pendingApprovals = input.sessions.flatMap((session) => session.pendingApprovals);
  if (pendingApprovals.length > 0) {
    const latest = pendingApprovals.at(-1);
    return {
      attentionKind: TaskAttentionKind.APPROVAL,
      attentionReason: latest?.summary || "需要批准一项操作",
      status: BoardTaskStatus.WAITING,
    };
  }

  const pendingInputs = input.sessions.flatMap((session) => session.pendingInputs);
  const pendingPlanReviews = pendingInputs.filter(
    (item) => item.kind === UserInputRequestKind.PLAN_REVIEW,
  );
  if (pendingPlanReviews.length > 0) {
    const latest = pendingPlanReviews.at(-1);
    return {
      attentionKind: TaskAttentionKind.PLAN_REVIEW,
      attentionReason: latest?.questions[0]?.question ?? "需要确认执行计划",
      status: BoardTaskStatus.WAITING,
    };
  }

  if (pendingInputs.length > 0) {
    const latest = pendingInputs.at(-1);
    return {
      attentionKind: TaskAttentionKind.INPUT,
      attentionReason: latest?.questions[0]?.question ?? "需要补充信息",
      status: BoardTaskStatus.WAITING,
    };
  }

  const hasRunningSession = input.sessions.some(
    (session) => session.executionStatus === TaskSessionExecutionStatus.RUNNING,
  );
  const hasQueuedSession = input.sessions.some(
    (session) => session.executionStatus === TaskSessionExecutionStatus.QUEUED,
  );
  if (input.isWorkerActive) {
    return {
      attentionKind: null,
      attentionReason: null,
      status: !hasRunningSession && hasQueuedSession
        ? BoardTaskStatus.QUEUED
        : BoardTaskStatus.IN_PROGRESS,
    };
  }

  // 没有新一轮执行时，Worker 验收结论和用户确认优先于旧会话的执行结果。
  if (!hasRunningSession && !hasQueuedSession) {
    if (input.currentStatus === BoardTaskStatus.CONFIRMATION) {
      return {
        attentionKind: TaskAttentionKind.CONFIRMATION,
        attentionReason: null,
        status: BoardTaskStatus.CONFIRMATION,
      };
    }
    if (input.currentStatus === BoardTaskStatus.COMPLETED && input.completedAt !== null) {
      return {
        attentionKind: null,
        attentionReason: null,
        status: BoardTaskStatus.COMPLETED,
      };
    }
  }

  const failedSession = input.sessions.find(
    (session) => session.executionStatus === TaskSessionExecutionStatus.FAILED,
  );
  if (failedSession) {
    return {
      attentionKind: TaskAttentionKind.FAILED,
      attentionReason: failedSession.failureReason || failedSession.summary || "任务执行失败",
      status: BoardTaskStatus.WAITING,
    };
  }

  const abortedSession = input.sessions.find(
    (session) => session.executionStatus === TaskSessionExecutionStatus.ABORTED,
  );
  if (abortedSession) {
    return {
      attentionKind: TaskAttentionKind.ABORTED,
      attentionReason: abortedSession.isUserPaused
        ? "用户已在会话中手动暂停，调度已停止驱动"
        : abortedSession.failureReason || abortedSession.summary || "任务已中止",
      status: BoardTaskStatus.WAITING,
    };
  }

  const blockedSession = input.sessions.find(
    (session) => session.executionStatus === TaskSessionExecutionStatus.BLOCKED,
  );
  if (blockedSession) {
    return {
      attentionKind: TaskAttentionKind.BLOCKED,
      attentionReason: blockedSession.summary || "任务受阻，需要处理",
      status: BoardTaskStatus.WAITING,
    };
  }

  const waitingSession = input.sessions.find(
    (session) => session.executionStatus === TaskSessionExecutionStatus.WAITING,
  );
  if (waitingSession) {
    return {
      attentionKind: TaskAttentionKind.INPUT,
      attentionReason: waitingSession.summary || "等待进一步指示",
      status: BoardTaskStatus.WAITING,
    };
  }

  if (hasRunningSession) {
    return {
      attentionKind: null,
      attentionReason: null,
      status: BoardTaskStatus.IN_PROGRESS,
    };
  }

  if (hasQueuedSession) {
    return {
      attentionKind: null,
      attentionReason: null,
      status: BoardTaskStatus.QUEUED,
    };
  }

  return {
    attentionKind: null,
    attentionReason: null,
    status: BoardTaskStatus.PENDING,
  };
}

export function readRunFailureMessage(data: unknown): string | null {
  if (!isPlainObject(data) || typeof data.message !== "string") return null;
  const trimmed = (data as RunFailureData).message.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 从指定 Run 的最新 Todo 或 Plan 汇总当前步骤、完成数和文件变更。 */
export function deriveRunMetrics(
  events: readonly HarnessEvent[],
  runId: string,
): DerivedRunMetrics {
  let todoStep: string | null = null;
  let planStep: string | null = null;
  let failureMessage: string | null = null;
  let todoProgress: BoardTaskProgress | null = null;
  let planProgress: BoardTaskProgress | null = null;
  let terminalStatus: TaskRunTerminalStatus | undefined;
  const filePaths = new Set<string>();

  for (const event of events) {
    if (event.runId !== runId) continue;
    if (event.type === HarnessEventType.TODO_UPDATED && isTodoUpdatedData(event.data)) {
      const todos = event.data.todos.filter((todo) => todo.status !== TodoStatus.CANCELLED);
      todoStep =
        todos.find((todo) => todo.status === TodoStatus.IN_PROGRESS)?.content ??
        todos.find((todo) => todo.status === TodoStatus.BLOCKED)?.content ??
        todos.find((todo) => todo.status === TodoStatus.PENDING)?.content ??
        null;
      todoProgress = {
        completed: todos.filter((todo) => todo.status === TodoStatus.COMPLETED).length,
        total: todos.length,
      };
    }
    if (event.type === HarnessEventType.PLAN_UPDATED && isPlanUpdatedData(event.data)) {
      planStep =
        event.data.plan.find((step) => step.status === PlanStepStatus.IN_PROGRESS)?.step ??
        event.data.plan.find((step) => step.status === PlanStepStatus.PENDING)?.step ??
        null;
      planProgress = {
        completed: event.data.plan.filter((step) => step.status === PlanStepStatus.COMPLETED).length,
        total: event.data.plan.length,
      };
    }
    if (
      event.type === HarnessEventType.FILE_CHANGED &&
      isPlainObject(event.data) &&
      typeof event.data.path === "string"
    ) {
      filePaths.add((event.data as FileChangedData).path);
    }
    if (event.type === HarnessEventType.RUN_FAILED || event.type === HarnessEventType.RUN_ABORTED) {
      failureMessage = readRunFailureMessage(event.data) ?? failureMessage;
      terminalStatus =
        event.type === HarnessEventType.RUN_FAILED
          ? TaskRunTerminalStatus.FAILED
          : TaskRunTerminalStatus.ABORTED;
    }
    if (event.type === HarnessEventType.RUN_COMPLETED) {
      failureMessage = null;
      terminalStatus = TaskRunTerminalStatus.COMPLETED;
    }
  }

  // Todo 和 Plan 各自保留最新快照，步骤和完成数使用同一来源。
  return {
    currentStep: todoProgress === null ? planStep : todoStep,
    failureMessage,
    filePaths,
    progress: todoProgress ?? planProgress,
    ...(terminalStatus === undefined ? {} : { terminalStatus }),
  };
}
