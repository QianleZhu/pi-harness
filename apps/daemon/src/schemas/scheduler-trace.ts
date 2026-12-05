import { type Static, Type } from "typebox";

export const SchedulerTraceStatus = {
  COMPLETED: "completed",
  FAILED: "failed",
} as const;
export type SchedulerTraceStatus = (typeof SchedulerTraceStatus)[keyof typeof SchedulerTraceStatus];

export const SchedulerTraceStepKind = {
  INPUT: "input",
  MEMORY_LOAD: "memory_load",
  COMPACTION: "compaction",
  MODEL_CALL: "model_call",
  TOOL_CALL: "tool_call",
  ROUTE_DECISION: "route_decision",
  IM_REPLY: "im_reply",
} as const;
export type SchedulerTraceStepKind =
  (typeof SchedulerTraceStepKind)[keyof typeof SchedulerTraceStepKind];

export const SchedulerTraceStepStatus = {
  OK: "ok",
  ERROR: "error",
} as const;
export type SchedulerTraceStepStatus =
  (typeof SchedulerTraceStepStatus)[keyof typeof SchedulerTraceStepStatus];

export const SchedulerTraceCompactionMode = {
  NONE: "none",
  MASK: "mask",
  SUMMARY: "summary",
} as const;
export type SchedulerTraceCompactionMode =
  (typeof SchedulerTraceCompactionMode)[keyof typeof SchedulerTraceCompactionMode];

export const SchedulerTraceInputKind = {
  USER_MESSAGE: "user_message",
  SESSION_REPORT: "session_report",
  SESSION_HANDBACK: "session_handback",
  SESSION_FAILED: "session_failed",
  ATTENTION_RESOLVED: "attention_resolved",
} as const;
export type SchedulerTraceInputKind =
  (typeof SchedulerTraceInputKind)[keyof typeof SchedulerTraceInputKind];

export const SchedulerTraceErrorSchema = Type.Object({
  code: Type.Optional(Type.String({ minLength: 1 })),
  message: Type.String(),
});
export type SchedulerTraceError = Static<typeof SchedulerTraceErrorSchema>;

export const SchedulerTraceUsageSchema = Type.Object({
  cacheReadTokens: Type.Integer({ minimum: 0 }),
  cacheWriteTokens: Type.Integer({ minimum: 0 }),
  costUsd: Type.Optional(Type.Number({ minimum: 0 })),
  inputTokens: Type.Integer({ minimum: 0 }),
  outputTokens: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
});
export type SchedulerTraceUsage = Static<typeof SchedulerTraceUsageSchema>;

export const SchedulerTraceInputSchema = Type.Object({
  imMessageId: Type.Optional(Type.String({ minLength: 1 })),
  inboxId: Type.String({ minLength: 1 }),
  kind: Type.Union([
    Type.Literal(SchedulerTraceInputKind.USER_MESSAGE),
    Type.Literal(SchedulerTraceInputKind.SESSION_REPORT),
    Type.Literal(SchedulerTraceInputKind.SESSION_HANDBACK),
    Type.Literal(SchedulerTraceInputKind.SESSION_FAILED),
    Type.Literal(SchedulerTraceInputKind.ATTENTION_RESOLVED),
  ]),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
  summary: Type.String(),
  taskId: Type.Optional(Type.String({ minLength: 1 })),
});
export type SchedulerTraceInput = Static<typeof SchedulerTraceInputSchema>;

export const SchedulerTraceContextSnapshotSchema = Type.Object({
  compactTaskCount: Type.Integer({ minimum: 0 }),
  compaction: Type.Union([
    Type.Literal(SchedulerTraceCompactionMode.NONE),
    Type.Literal(SchedulerTraceCompactionMode.MASK),
    Type.Literal(SchedulerTraceCompactionMode.SUMMARY),
  ]),
  didSplitContext: Type.Boolean(),
  estimatedPromptTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  loadedMemorySources: Type.Array(Type.String({ minLength: 1 })),
  workspaceCount: Type.Integer({ minimum: 0 }),
});
export type SchedulerTraceContextSnapshot = Static<typeof SchedulerTraceContextSnapshotSchema>;

export const SchedulerTraceStepSchema = Type.Object({
  detail: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  durationMs: Type.Integer({ minimum: 0 }),
  endedAt: Type.Integer({ minimum: 0 }),
  index: Type.Integer({ minimum: 0 }),
  kind: Type.Union([
    Type.Literal(SchedulerTraceStepKind.INPUT),
    Type.Literal(SchedulerTraceStepKind.MEMORY_LOAD),
    Type.Literal(SchedulerTraceStepKind.COMPACTION),
    Type.Literal(SchedulerTraceStepKind.MODEL_CALL),
    Type.Literal(SchedulerTraceStepKind.TOOL_CALL),
    Type.Literal(SchedulerTraceStepKind.ROUTE_DECISION),
    Type.Literal(SchedulerTraceStepKind.IM_REPLY),
  ]),
  label: Type.String({ minLength: 1 }),
  startedAt: Type.Integer({ minimum: 0 }),
  status: Type.Union([
    Type.Literal(SchedulerTraceStepStatus.OK),
    Type.Literal(SchedulerTraceStepStatus.ERROR),
  ]),
  stepId: Type.String({ minLength: 1 }),
});
export type SchedulerTraceStep = Static<typeof SchedulerTraceStepSchema>;

export const SchedulerTraceDispatchedTaskSchema = Type.Object({
  action: Type.String({ minLength: 1 }),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
  taskId: Type.String({ minLength: 1 }),
  taskTitle: Type.Optional(Type.String()),
});
export type SchedulerTraceDispatchedTask = Static<typeof SchedulerTraceDispatchedTaskSchema>;

export const SchedulerTraceTurnSchema = Type.Object({
  contextSnapshot: SchedulerTraceContextSnapshotSchema,
  dispatchedTasks: Type.Array(SchedulerTraceDispatchedTaskSchema),
  durationMs: Type.Integer({ minimum: 0 }),
  endedAt: Type.Integer({ minimum: 0 }),
  error: Type.Optional(SchedulerTraceErrorSchema),
  inputs: Type.Array(SchedulerTraceInputSchema),
  localDate: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  modelId: Type.String({ minLength: 1 }),
  providerId: Type.String({ minLength: 1 }),
  replyMessageIds: Type.Array(Type.String({ minLength: 1 })),
  segmentId: Type.String({ minLength: 1 }),
  startedAt: Type.Integer({ minimum: 0 }),
  status: Type.Union([
    Type.Literal(SchedulerTraceStatus.COMPLETED),
    Type.Literal(SchedulerTraceStatus.FAILED),
  ]),
  steps: Type.Array(SchedulerTraceStepSchema),
  thinkingLevel: Type.Optional(Type.String({ minLength: 1 })),
  turnId: Type.String({ minLength: 1 }),
  usage: SchedulerTraceUsageSchema,
});
export type SchedulerTraceTurn = Static<typeof SchedulerTraceTurnSchema>;

export const SchedulerTraceDaySummarySchema = Type.Object({
  completedTurns: Type.Integer({ minimum: 0 }),
  failedTurns: Type.Integer({ minimum: 0 }),
  totalDurationMs: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
  totalTurns: Type.Integer({ minimum: 0 }),
});
export type SchedulerTraceDaySummary = Static<typeof SchedulerTraceDaySummarySchema>;
