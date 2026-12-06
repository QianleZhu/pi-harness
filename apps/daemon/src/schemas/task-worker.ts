import { type Static, Type } from "typebox";

export const TaskRunTerminalStatus = {
  ABORTED: "aborted",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;
export type TaskRunTerminalStatus =
  (typeof TaskRunTerminalStatus)[keyof typeof TaskRunTerminalStatus];

export const TaskSessionRunResultSchema = Type.Object({
  changedFiles: Type.Array(Type.String()),
  errorMessage: Type.Optional(Type.String()),
  finalText: Type.String(),
  finishedAt: Type.Integer({ minimum: 0 }),
  runId: Type.String({ minLength: 1 }),
  terminalStatus: Type.Union([
    Type.Literal(TaskRunTerminalStatus.COMPLETED),
    Type.Literal(TaskRunTerminalStatus.FAILED),
    Type.Literal(TaskRunTerminalStatus.ABORTED),
  ]),
});
export type TaskSessionRunResult = Static<typeof TaskSessionRunResultSchema>;

export const TaskWorkerReportOutcome = {
  BLOCKED: "blocked",
  FAILED: "failed",
  NEEDS_INPUT: "needs_input",
  READY: "ready",
} as const;
export type TaskWorkerReportOutcome =
  (typeof TaskWorkerReportOutcome)[keyof typeof TaskWorkerReportOutcome];

export const SchedulerInboxKind = {
  ATTENTION_RESOLVED: "attention_resolved",
  SESSION_FAILED: "session_failed",
  SESSION_HANDBACK: "session_handback",
  SESSION_REPORT: "session_report",
  USER_MESSAGE: "user_message",
} as const;
export type SchedulerInboxKind = (typeof SchedulerInboxKind)[keyof typeof SchedulerInboxKind];

export const SchedulerInboxStatus = {
  DONE: "done",
  FAILED: "failed",
  PENDING: "pending",
  PROCESSING: "processing",
} as const;
export type SchedulerInboxStatus = (typeof SchedulerInboxStatus)[keyof typeof SchedulerInboxStatus];

const SCHEDULER_INBOX_KINDS = new Set<string>(Object.values(SchedulerInboxKind));
const SCHEDULER_INBOX_STATUSES = new Set<string>(Object.values(SchedulerInboxStatus));

export function isSchedulerInboxKind(value: unknown): value is SchedulerInboxKind {
  return typeof value === "string" && SCHEDULER_INBOX_KINDS.has(value);
}

export function isSchedulerInboxStatus(value: unknown): value is SchedulerInboxStatus {
  return typeof value === "string" && SCHEDULER_INBOX_STATUSES.has(value);
}
