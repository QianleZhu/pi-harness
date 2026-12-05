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

export const DISPATCH_SOURCE_LABELS: Record<DispatchSource, string> = {
  [DispatchSource.SCHEDULER]: "调度派发",
  [DispatchSource.USER_DIRECT]: "手动",
  [DispatchSource.HANDBACK_RETRY]: "退回重试",
  [DispatchSource.SYSTEM_REMINDER]: "系统提醒",
};

export function formatDispatchPauseReason(reason: string | null): string {
  if (reason === DispatchPauseReason.PRIOR_RUN_FAILED) return "上一轮失败或中止，已暂停";
  if (reason === DispatchPauseReason.DAEMON_RESTARTED) return "重启前保留，已暂停自动发车";
  return "已暂停";
}
