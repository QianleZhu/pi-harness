export const BoardTaskStatus = {
  COMPLETED: "completed",
  CONFIRMATION: "confirmation",
  IN_PROGRESS: "in_progress",
  PENDING: "pending",
  QUEUED: "queued",
  WAITING: "waiting",
} as const;
export type BoardTaskStatus = (typeof BoardTaskStatus)[keyof typeof BoardTaskStatus];

export const TaskAttentionKind = {
  ABORTED: "aborted",
  APPROVAL: "approval",
  BLOCKED: "blocked",
  CONFIRMATION: "confirmation",
  FAILED: "failed",
  INPUT: "input",
  PLAN_REVIEW: "plan_review",
} as const;
export type TaskAttentionKind = (typeof TaskAttentionKind)[keyof typeof TaskAttentionKind];

export const TaskSessionExecutionStatus = {
  ABORTED: "aborted",
  BLOCKED: "blocked",
  FAILED: "failed",
  IDLE: "idle",
  QUEUED: "queued",
  READY: "ready",
  RUNNING: "running",
  WAITING: "waiting",
} as const;
export type TaskSessionExecutionStatus =
  (typeof TaskSessionExecutionStatus)[keyof typeof TaskSessionExecutionStatus];

export const TaskReportOutcome = {
  BLOCKED: "blocked",
  READY: "ready",
  WAITING: "waiting",
} as const;
export type TaskReportOutcome = (typeof TaskReportOutcome)[keyof typeof TaskReportOutcome];

export const TaskSessionSummarySource = {
  LLM: "llm",
  NONE: "none",
  REPORT: "report",
  RULE: "rule",
} as const;
export type TaskSessionSummarySource =
  (typeof TaskSessionSummarySource)[keyof typeof TaskSessionSummarySource];

export const WorkspaceIsolationMode = {
  AUTO: "auto",
  SHARED: "shared",
  WORKTREE: "worktree",
} as const;
export type WorkspaceIsolationMode =
  (typeof WorkspaceIsolationMode)[keyof typeof WorkspaceIsolationMode];

export const WorktreeState = {
  ACTIVE: "active",
  CLEANED: "cleaned",
  CONFLICT: "conflict",
  MERGED: "merged",
  NONE: "none",
} as const;
export type WorktreeState = (typeof WorktreeState)[keyof typeof WorktreeState];

export const BoardViewMode = {
  CHAT: "chat",
  MEMORY: "memory",
  TRACE: "trace",
} as const;
export type BoardViewMode = (typeof BoardViewMode)[keyof typeof BoardViewMode];

export const TaskListFilter = {
  ACTIVE: "active",
  ALL: "all",
  ATTENTION: "attention",
} as const;
export type TaskListFilter = (typeof TaskListFilter)[keyof typeof TaskListFilter];

export const SchedulerMessageRole = {
  ASSISTANT: "assistant",
  SYSTEM: "system",
  USER: "user",
} as const;
export type SchedulerMessageRole = (typeof SchedulerMessageRole)[keyof typeof SchedulerMessageRole];

export const SchedulerCardKind = {
  APPROVAL_REQUEST: "approval_request",
  DISPATCH_RECEIPT: "dispatch_receipt",
  HANDBACK_ESCALATION: "handback_escalation",
  INPUT_REQUEST: "input_request",
  QUEUE_PAUSED_NOTICE: "queue_paused_notice",
  TASK_CONFIRMATION: "task_confirmation",
  TASK_FAILURE: "task_failure",
} as const;
export type SchedulerCardKind = (typeof SchedulerCardKind)[keyof typeof SchedulerCardKind];

export const SchedulerCardStatus = {
  ACTIVE: "active",
  DISMISSED: "dismissed",
  EXPIRED: "expired",
  RESOLVED: "resolved",
} as const;
export type SchedulerCardStatus = (typeof SchedulerCardStatus)[keyof typeof SchedulerCardStatus];

export const SchedulerMemoryStatus = {
  INDEXED: "indexed",
  STALE: "stale",
  UNAVAILABLE: "unavailable",
  UNINDEXED: "unindexed",
} as const;
export type SchedulerMemoryStatus =
  (typeof SchedulerMemoryStatus)[keyof typeof SchedulerMemoryStatus];

export const SchedulerTraceStatus = {
  COMPLETED: "completed",
  FAILED: "failed",
} as const;
export type SchedulerTraceStatus = (typeof SchedulerTraceStatus)[keyof typeof SchedulerTraceStatus];

export const SchedulerTraceStepKind = {
  COMPACTION: "compaction",
  IM_REPLY: "im_reply",
  INPUT: "input",
  MEMORY_LOAD: "memory_load",
  MODEL_CALL: "model_call",
  ROUTE_DECISION: "route_decision",
  TOOL_CALL: "tool_call",
} as const;
export type SchedulerTraceStepKind =
  (typeof SchedulerTraceStepKind)[keyof typeof SchedulerTraceStepKind];

export const SchedulerTraceStepStatus = {
  ERROR: "error",
  OK: "ok",
} as const;
export type SchedulerTraceStepStatus =
  (typeof SchedulerTraceStepStatus)[keyof typeof SchedulerTraceStepStatus];

export const SchedulerTraceCompactionMode = {
  MASK: "mask",
  NONE: "none",
  SUMMARY: "summary",
} as const;
export type SchedulerTraceCompactionMode =
  (typeof SchedulerTraceCompactionMode)[keyof typeof SchedulerTraceCompactionMode];

export const BOARD_TASK_STATUS_LABELS: Record<BoardTaskStatus, string> = {
  [BoardTaskStatus.COMPLETED]: "已完成",
  [BoardTaskStatus.CONFIRMATION]: "待验收",
  [BoardTaskStatus.IN_PROGRESS]: "执行中",
  [BoardTaskStatus.PENDING]: "待开始",
  [BoardTaskStatus.QUEUED]: "排队中",
  [BoardTaskStatus.WAITING]: "需处理",
};

export const TASK_SESSION_STATUS_LABELS: Record<TaskSessionExecutionStatus, string> = {
  [TaskSessionExecutionStatus.ABORTED]: "已中止",
  [TaskSessionExecutionStatus.BLOCKED]: "已阻塞",
  [TaskSessionExecutionStatus.FAILED]: "失败",
  [TaskSessionExecutionStatus.IDLE]: "空闲",
  [TaskSessionExecutionStatus.QUEUED]: "排队中",
  [TaskSessionExecutionStatus.READY]: "就绪",
  [TaskSessionExecutionStatus.RUNNING]: "运行中",
  [TaskSessionExecutionStatus.WAITING]: "等待输入",
};

export const SCHEDULER_MEMORY_STATUS_LABELS: Record<SchedulerMemoryStatus, string> = {
  [SchedulerMemoryStatus.INDEXED]: "已索引",
  [SchedulerMemoryStatus.STALE]: "索引失同步",
  [SchedulerMemoryStatus.UNAVAILABLE]: "不可用",
  [SchedulerMemoryStatus.UNINDEXED]: "未索引",
};

export const SCHEDULER_MEMORY_CORE_SOURCE_IDS = {
  INDEX: "memory/_index.md",
  SOUL: "SOUL.md",
  USER_PROFILE: "memory/user-profile.md",
} as const;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface BoardRouteSearch {
  archived?: boolean;
  date?: string;
  q?: string;
  sourceId?: string;
  status?: TaskListFilter;
  taskId?: string;
  view: BoardViewMode;
  workspaceId?: string;
}

export function isBoardViewMode(value: unknown): value is BoardViewMode {
  return (
    value === BoardViewMode.CHAT || value === BoardViewMode.TRACE || value === BoardViewMode.MEMORY
  );
}

export function isTaskListFilter(value: unknown): value is TaskListFilter {
  return (
    value === TaskListFilter.ALL ||
    value === TaskListFilter.ATTENTION ||
    value === TaskListFilter.ACTIVE
  );
}

export function parseBoardSearch(search: Record<string, unknown>): BoardRouteSearch {
  const view = isBoardViewMode(search.view) ? search.view : BoardViewMode.CHAT;
  const taskId =
    typeof search.taskId === "string" &&
    search.taskId.trim().length > 0 &&
    search.taskId.length <= 120
      ? search.taskId.trim()
      : undefined;
  const date =
    typeof search.date === "string" && DATE_PATTERN.test(search.date) ? search.date : undefined;
  const sourceId =
    typeof search.sourceId === "string" &&
    search.sourceId.trim().length > 0 &&
    search.sourceId.length <= 160
      ? search.sourceId.trim()
      : undefined;
  const q =
    typeof search.q === "string" && search.q.trim().length > 0 && search.q.length <= 200
      ? search.q
      : undefined;
  const workspaceId =
    typeof search.workspaceId === "string" &&
    search.workspaceId.trim().length > 0 &&
    search.workspaceId.length <= 120
      ? search.workspaceId.trim()
      : undefined;
  const status = isTaskListFilter(search.status) ? search.status : undefined;
  const archived =
    search.archived === true || search.archived === "true" || search.archived === "1"
      ? true
      : undefined;

  return {
    ...(archived ? { archived } : {}),
    ...(date === undefined ? {} : { date }),
    ...(q === undefined ? {} : { q }),
    ...(sourceId === undefined ? {} : { sourceId }),
    ...(status === undefined ? {} : { status }),
    ...(taskId === undefined ? {} : { taskId }),
    view,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
}

export function isTaskNeedsAttention(task: {
  archivedAt: number | null;
  attentionKind: TaskAttentionKind | null;
  status: BoardTaskStatus;
}): boolean {
  if (task.archivedAt !== null) return false;
  return (
    task.status === BoardTaskStatus.WAITING ||
    task.status === BoardTaskStatus.CONFIRMATION ||
    task.attentionKind !== null
  );
}
