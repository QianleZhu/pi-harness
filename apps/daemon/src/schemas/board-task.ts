export const BoardTaskStatus = {
  PENDING: "pending",
  QUEUED: "queued",
  IN_PROGRESS: "in_progress",
  WAITING: "waiting",
  CONFIRMATION: "confirmation",
  COMPLETED: "completed",
} as const;
export type BoardTaskStatus = (typeof BoardTaskStatus)[keyof typeof BoardTaskStatus];

export const TaskAttentionKind = {
  APPROVAL: "approval",
  INPUT: "input",
  PLAN_REVIEW: "plan_review",
  BLOCKED: "blocked",
  FAILED: "failed",
  ABORTED: "aborted",
  CONFIRMATION: "confirmation",
} as const;
export type TaskAttentionKind = (typeof TaskAttentionKind)[keyof typeof TaskAttentionKind];

export const TaskSessionExecutionStatus = {
  IDLE: "idle",
  QUEUED: "queued",
  RUNNING: "running",
  WAITING: "waiting",
  READY: "ready",
  BLOCKED: "blocked",
  FAILED: "failed",
  ABORTED: "aborted",
} as const;
export type TaskSessionExecutionStatus =
  (typeof TaskSessionExecutionStatus)[keyof typeof TaskSessionExecutionStatus];

export const TaskSessionSummarySource = {
  NONE: "none",
  REPORT: "report",
  RULE: "rule",
  LLM: "llm",
} as const;
export type TaskSessionSummarySource =
  (typeof TaskSessionSummarySource)[keyof typeof TaskSessionSummarySource];

export const DispatchSource = {
  SCHEDULER: "scheduler",
  USER_DIRECT: "user_direct",
  HANDBACK_RETRY: "handback_retry",
  SYSTEM_REMINDER: "system_reminder",
} as const;
export type DispatchSource = (typeof DispatchSource)[keyof typeof DispatchSource];

export const DispatchDeliveryMode = {
  NEW_RUN: "new_run",
  FOLLOW_UP: "follow_up",
  STEER: "steer",
} as const;
export type DispatchDeliveryMode = (typeof DispatchDeliveryMode)[keyof typeof DispatchDeliveryMode];

export const DispatchPriority = {
  NORMAL: "normal",
  HUMAN_WAKE: "human_wake",
  FORCE_NOW: "force_now",
} as const;
export type DispatchPriority = (typeof DispatchPriority)[keyof typeof DispatchPriority];

export const DispatchQueueStatus = {
  QUEUED: "queued",
  PAUSED: "paused",
  DISPATCHED: "dispatched",
  CANCELLED: "cancelled",
} as const;
export type DispatchQueueStatus = (typeof DispatchQueueStatus)[keyof typeof DispatchQueueStatus];

export const DispatchPauseReason = {
  PRIOR_RUN_FAILED: "prior_run_failed",
  DAEMON_RESTARTED: "daemon_restarted",
} as const;
export type DispatchPauseReason = (typeof DispatchPauseReason)[keyof typeof DispatchPauseReason];

export const SessionRunDispatchStatus = {
  STARTED: "started",
  QUEUED: "queued",
  DELIVERED: "delivered",
} as const;
export type SessionRunDispatchStatus =
  (typeof SessionRunDispatchStatus)[keyof typeof SessionRunDispatchStatus];

export const DispatchQueueSubmitAction = {
  SEND_NOW: "send_now",
  APPEND: "append",
} as const;
export type DispatchQueueSubmitAction =
  (typeof DispatchQueueSubmitAction)[keyof typeof DispatchQueueSubmitAction];

export const WorkspaceIsolationMode = {
  AUTO: "auto",
  SHARED: "shared",
  WORKTREE: "worktree",
} as const;
export type WorkspaceIsolationMode =
  (typeof WorkspaceIsolationMode)[keyof typeof WorkspaceIsolationMode];

export const WorktreeState = {
  NONE: "none",
  ACTIVE: "active",
  MERGED: "merged",
  CONFLICT: "conflict",
  CLEANED: "cleaned",
} as const;
export type WorktreeState = (typeof WorktreeState)[keyof typeof WorktreeState];

export const TaskReportOutcome = {
  READY: "ready",
  BLOCKED: "blocked",
  WAITING: "waiting",
} as const;
export type TaskReportOutcome = (typeof TaskReportOutcome)[keyof typeof TaskReportOutcome];

export const SchedulerMessageRole = {
  USER: "user",
  ASSISTANT: "assistant",
  SYSTEM: "system",
} as const;
export type SchedulerMessageRole = (typeof SchedulerMessageRole)[keyof typeof SchedulerMessageRole];

export const SchedulerCardKind = {
  DISPATCH_RECEIPT: "dispatch_receipt",
  APPROVAL_REQUEST: "approval_request",
  INPUT_REQUEST: "input_request",
  TASK_CONFIRMATION: "task_confirmation",
  TASK_FAILURE: "task_failure",
  HANDBACK_ESCALATION: "handback_escalation",
  QUEUE_PAUSED_NOTICE: "queue_paused_notice",
} as const;
export type SchedulerCardKind = (typeof SchedulerCardKind)[keyof typeof SchedulerCardKind];

export const SchedulerCardStatus = {
  ACTIVE: "active",
  RESOLVED: "resolved",
  EXPIRED: "expired",
  DISMISSED: "dismissed",
} as const;
export type SchedulerCardStatus = (typeof SchedulerCardStatus)[keyof typeof SchedulerCardStatus];

export const SchedulerMemoryStatus = {
  INDEXED: "indexed",
  UNINDEXED: "unindexed",
  STALE: "stale",
  UNAVAILABLE: "unavailable",
} as const;
export type SchedulerMemoryStatus =
  (typeof SchedulerMemoryStatus)[keyof typeof SchedulerMemoryStatus];

export const TaskCenterEventType = {
  TASK_UPSERTED: "task.upserted",
  TASK_REMOVED: "task.removed",
  ATTENTION_CHANGED: "attention.changed",
  QUEUE_CHANGED: "queue.changed",
  SCHEDULER_STATE_CHANGED: "scheduler.state_changed",
  IM_MESSAGE_CREATED: "im.message_created",
  IM_MESSAGE_UPDATED: "im.message_updated",
  SLOTS_CHANGED: "slots.changed",
} as const;
export type TaskCenterEventType = (typeof TaskCenterEventType)[keyof typeof TaskCenterEventType];

export const TaskCenterErrorCode = {
  TASK_NOT_FOUND: "BOARD_TASK_NOT_FOUND",
  TASK_INVALID: "BOARD_TASK_INVALID",
  QUEUE_ITEM_NOT_FOUND: "DISPATCH_QUEUE_ITEM_NOT_FOUND",
  QUEUE_ITEM_NOT_EDITABLE: "DISPATCH_QUEUE_ITEM_NOT_EDITABLE",
  QUEUE_ITEM_SESSION_RUNNING: "DISPATCH_QUEUE_SESSION_RUNNING",
  DISPATCH_SESSION_REJECTED: "DISPATCH_SESSION_REJECTED",
  SCHEDULER_MEMORY_INVALID: "SCHEDULER_MEMORY_INVALID",
  SCHEDULER_MEMORY_NOT_FOUND: "SCHEDULER_MEMORY_NOT_FOUND",
  SCHEDULER_MEMORY_CONFLICT: "SCHEDULER_MEMORY_CONFLICT",
  SCHEDULER_TRACE_INVALID_DATE: "SCHEDULER_TRACE_INVALID_DATE",
  SCHEDULER_TRACE_CORRUPTED: "SCHEDULER_TRACE_CORRUPTED",
  WORKTREE_NOT_GIT_REPO: "WORKTREE_NOT_GIT_REPO",
  WORKTREE_SESSION_RUNNING: "WORKTREE_SESSION_RUNNING",
  WORKTREE_MAIN_DIRTY: "WORKTREE_MAIN_DIRTY",
  WORKTREE_MERGE_CONFLICT: "WORKTREE_MERGE_CONFLICT",
  WORKTREE_UNMERGED: "WORKTREE_UNMERGED",
} as const;
export type TaskCenterErrorCode = (typeof TaskCenterErrorCode)[keyof typeof TaskCenterErrorCode];

const BOARD_TASK_STATUSES = new Set<string>(Object.values(BoardTaskStatus));
const TASK_ATTENTION_KINDS = new Set<string>(Object.values(TaskAttentionKind));
const TASK_SESSION_EXECUTION_STATUSES = new Set<string>(Object.values(TaskSessionExecutionStatus));
const TASK_SESSION_SUMMARY_SOURCES = new Set<string>(Object.values(TaskSessionSummarySource));
const DISPATCH_SOURCES = new Set<string>(Object.values(DispatchSource));
const DISPATCH_DELIVERY_MODES = new Set<string>(Object.values(DispatchDeliveryMode));
const DISPATCH_PRIORITIES = new Set<string>(Object.values(DispatchPriority));
const DISPATCH_QUEUE_STATUSES = new Set<string>(Object.values(DispatchQueueStatus));
const WORKSPACE_ISOLATION_MODES = new Set<string>(Object.values(WorkspaceIsolationMode));
const WORKTREE_STATES = new Set<string>(Object.values(WorktreeState));
const TASK_REPORT_OUTCOMES = new Set<string>(Object.values(TaskReportOutcome));
const SCHEDULER_MESSAGE_ROLES = new Set<string>(Object.values(SchedulerMessageRole));
const SCHEDULER_CARD_KINDS = new Set<string>(Object.values(SchedulerCardKind));
const SCHEDULER_CARD_STATUSES = new Set<string>(Object.values(SchedulerCardStatus));
const SCHEDULER_MEMORY_STATUSES = new Set<string>(Object.values(SchedulerMemoryStatus));

export function isBoardTaskStatus(value: unknown): value is BoardTaskStatus {
  return typeof value === "string" && BOARD_TASK_STATUSES.has(value);
}

export function isTaskAttentionKind(value: unknown): value is TaskAttentionKind {
  return typeof value === "string" && TASK_ATTENTION_KINDS.has(value);
}

export function isTaskSessionExecutionStatus(value: unknown): value is TaskSessionExecutionStatus {
  return typeof value === "string" && TASK_SESSION_EXECUTION_STATUSES.has(value);
}

export function isTaskSessionSummarySource(value: unknown): value is TaskSessionSummarySource {
  return typeof value === "string" && TASK_SESSION_SUMMARY_SOURCES.has(value);
}

export function isDispatchSource(value: unknown): value is DispatchSource {
  return typeof value === "string" && DISPATCH_SOURCES.has(value);
}

export function isDispatchDeliveryMode(value: unknown): value is DispatchDeliveryMode {
  return typeof value === "string" && DISPATCH_DELIVERY_MODES.has(value);
}

export function isDispatchPriority(value: unknown): value is DispatchPriority {
  return typeof value === "string" && DISPATCH_PRIORITIES.has(value);
}

export function isDispatchQueueStatus(value: unknown): value is DispatchQueueStatus {
  return typeof value === "string" && DISPATCH_QUEUE_STATUSES.has(value);
}

export function isWorkspaceIsolationMode(value: unknown): value is WorkspaceIsolationMode {
  return typeof value === "string" && WORKSPACE_ISOLATION_MODES.has(value);
}

export function isWorktreeState(value: unknown): value is WorktreeState {
  return typeof value === "string" && WORKTREE_STATES.has(value);
}

export function isTaskReportOutcome(value: unknown): value is TaskReportOutcome {
  return typeof value === "string" && TASK_REPORT_OUTCOMES.has(value);
}

export function isSchedulerMessageRole(value: unknown): value is SchedulerMessageRole {
  return typeof value === "string" && SCHEDULER_MESSAGE_ROLES.has(value);
}

export function isSchedulerCardKind(value: unknown): value is SchedulerCardKind {
  return typeof value === "string" && SCHEDULER_CARD_KINDS.has(value);
}

export function isSchedulerCardStatus(value: unknown): value is SchedulerCardStatus {
  return typeof value === "string" && SCHEDULER_CARD_STATUSES.has(value);
}

export function isSchedulerMemoryStatus(value: unknown): value is SchedulerMemoryStatus {
  return typeof value === "string" && SCHEDULER_MEMORY_STATUSES.has(value);
}
