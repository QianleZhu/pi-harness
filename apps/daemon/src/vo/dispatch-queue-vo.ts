import { type Static, Type } from "typebox";
import {
  DispatchDeliveryMode,
  DispatchPriority,
  DispatchQueueStatus,
  DispatchSource,
} from "../schemas/board-task.js";

export const DispatchQueueItemVoSchema = Type.Object({
  attachmentCount: Type.Integer({ minimum: 0 }),
  createdAt: Type.Integer({ minimum: 0 }),
  deliveryMode: Type.Union([
    Type.Literal(DispatchDeliveryMode.NEW_RUN),
    Type.Literal(DispatchDeliveryMode.FOLLOW_UP),
    Type.Literal(DispatchDeliveryMode.STEER),
  ]),
  dispatchedRunId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  handbackCount: Type.Integer({ minimum: 0 }),
  id: Type.String({ format: "uuid" }),
  originImMessageId: Type.Union([Type.String(), Type.Null()]),
  pauseReason: Type.Union([Type.String(), Type.Null()]),
  payloadJson: Type.String(),
  position: Type.Integer({ minimum: 0 }),
  priority: Type.Union([
    Type.Literal(DispatchPriority.NORMAL),
    Type.Literal(DispatchPriority.HUMAN_WAKE),
    Type.Literal(DispatchPriority.FORCE_NOW),
  ]),
  prompt: Type.String(),
  referenceCount: Type.Integer({ minimum: 0 }),
  rejectedSessionIds: Type.Array(Type.String()),
  sessionId: Type.String({ format: "uuid" }),
  source: Type.Union([
    Type.Literal(DispatchSource.SCHEDULER),
    Type.Literal(DispatchSource.USER_DIRECT),
    Type.Literal(DispatchSource.HANDBACK_RETRY),
    Type.Literal(DispatchSource.SYSTEM_REMINDER),
  ]),
  status: Type.Union([
    Type.Literal(DispatchQueueStatus.QUEUED),
    Type.Literal(DispatchQueueStatus.PAUSED),
    Type.Literal(DispatchQueueStatus.DISPATCHED),
    Type.Literal(DispatchQueueStatus.CANCELLED),
  ]),
  taskId: Type.String({ format: "uuid" }),
  updatedAt: Type.Integer({ minimum: 0 }),
});
export type DispatchQueueItemVo = Static<typeof DispatchQueueItemVoSchema>;

export const SlotSnapshotVoSchema = Type.Object({
  activeTaskIds: Type.Array(Type.String({ format: "uuid" })),
  activeTaskSessionCount: Type.Integer({ minimum: 0 }),
  activeTaskUsed: Type.Integer({ minimum: 0 }),
  directRunningSessionIds: Type.Array(Type.String({ format: "uuid" })),
  maxConcurrentTasks: Type.Integer({ minimum: 1 }),
  pausedCount: Type.Integer({ minimum: 0 }),
  pausedRestartCount: Type.Integer({ minimum: 0 }),
  queuedCount: Type.Integer({ minimum: 0 }),
  queuedTaskCount: Type.Integer({ minimum: 0 }),
  queuePaused: Type.Boolean(),
});
export type SlotSnapshotVo = Static<typeof SlotSnapshotVoSchema>;

export const DispatchQueueListVoSchema = Type.Object({
  items: Type.Array(DispatchQueueItemVoSchema),
  pausedRestartCount: Type.Integer({ minimum: 0 }),
  queuePaused: Type.Boolean(),
  slots: SlotSnapshotVoSchema,
});
export type DispatchQueueListVo = Static<typeof DispatchQueueListVoSchema>;

export const DispatchQueueRunNowVoSchema = Type.Object({
  item: DispatchQueueItemVoSchema,
  runId: Type.Optional(Type.String({ format: "uuid" })),
  slots: SlotSnapshotVoSchema,
  started: Type.Boolean(),
});
export type DispatchQueueRunNowVo = Static<typeof DispatchQueueRunNowVoSchema>;

export const DispatchQueueResumeAllVoSchema = Type.Object({
  queuePaused: Type.Boolean(),
  resumedCount: Type.Integer({ minimum: 0 }),
  slots: SlotSnapshotVoSchema,
});
export type DispatchQueueResumeAllVo = Static<typeof DispatchQueueResumeAllVoSchema>;
