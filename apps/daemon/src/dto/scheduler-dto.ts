import { type Static, Type } from "typebox";

export const ListSchedulerMessagesQueryDtoSchema = Type.Object({
  beforeSeq: Type.Optional(Type.Integer({ minimum: 1 })),
  limit: Type.Optional(Type.Integer({ maximum: 200, minimum: 1 })),
});
export type ListSchedulerMessagesQueryDto = Static<typeof ListSchedulerMessagesQueryDtoSchema>;

export const CreateSchedulerMessageDtoSchema = Type.Object({
  mentionedTaskIds: Type.Optional(
    Type.Array(Type.String({ maxLength: 120, minLength: 1 }), { maxItems: 20 }),
  ),
  replyToMessageId: Type.Optional(
    Type.Union([Type.String({ maxLength: 120, minLength: 1 }), Type.Null()]),
  ),
  text: Type.String({ maxLength: 16_000, minLength: 1 }),
});
export type CreateSchedulerMessageDto = Static<typeof CreateSchedulerMessageDtoSchema>;

export const SchedulerCardParamsDtoSchema = Type.Object({
  messageId: Type.String({ maxLength: 120, minLength: 1 }),
});
export type SchedulerCardParamsDto = Static<typeof SchedulerCardParamsDtoSchema>;
