import { type Static, Type } from "typebox";
import {
  SchedulerCardKind,
  SchedulerCardStatus,
  SchedulerMessageRole,
} from "../schemas/board-task.js";

const SchedulerMessageRoleSchema = Type.Union([
  Type.Literal(SchedulerMessageRole.USER),
  Type.Literal(SchedulerMessageRole.ASSISTANT),
  Type.Literal(SchedulerMessageRole.SYSTEM),
]);

const SchedulerCardKindSchema = Type.Union([
  Type.Literal(SchedulerCardKind.DISPATCH_RECEIPT),
  Type.Literal(SchedulerCardKind.APPROVAL_REQUEST),
  Type.Literal(SchedulerCardKind.INPUT_REQUEST),
  Type.Literal(SchedulerCardKind.TASK_CONFIRMATION),
  Type.Literal(SchedulerCardKind.TASK_FAILURE),
  Type.Literal(SchedulerCardKind.HANDBACK_ESCALATION),
  Type.Literal(SchedulerCardKind.QUEUE_PAUSED_NOTICE),
]);

const SchedulerCardStatusSchema = Type.Union([
  Type.Literal(SchedulerCardStatus.ACTIVE),
  Type.Literal(SchedulerCardStatus.RESOLVED),
  Type.Literal(SchedulerCardStatus.EXPIRED),
  Type.Literal(SchedulerCardStatus.DISMISSED),
]);

export const SchedulerMessageVoSchema = Type.Object({
  cardKind: Type.Union([SchedulerCardKindSchema, Type.Null()]),
  cardPayload: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
  cardRefId: Type.Union([Type.String(), Type.Null()]),
  cardStatus: Type.Union([SchedulerCardStatusSchema, Type.Null()]),
  createdAt: Type.Integer({ minimum: 0 }),
  id: Type.String(),
  localDate: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  mentionedTaskIds: Type.Array(Type.String()),
  replyToMessageId: Type.Union([Type.String(), Type.Null()]),
  role: SchedulerMessageRoleSchema,
  segmentId: Type.String(),
  seq: Type.Integer({ minimum: 1 }),
  text: Type.String(),
  traceTurnId: Type.Union([Type.String(), Type.Null()]),
  updatedAt: Type.Integer({ minimum: 0 }),
});
export type SchedulerMessageVo = Static<typeof SchedulerMessageVoSchema>;

export const SchedulerMessagePageVoSchema = Type.Object({
  hasMore: Type.Boolean(),
  messages: Type.Array(SchedulerMessageVoSchema),
  oldestSeq: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
});
export type SchedulerMessagePageVo = Static<typeof SchedulerMessagePageVoSchema>;

export const SchedulerStateVoSchema = Type.Object({
  activeSegmentId: Type.String(),
  isTyping: Type.Boolean(),
  latestSeq: Type.Integer({ minimum: 0 }),
});
export type SchedulerStateVo = Static<typeof SchedulerStateVoSchema>;
