import { type Static, Type } from "typebox";

export const DispatchQueueListQueryDtoSchema = Type.Object({
  includeResolved: Type.Optional(Type.Boolean()),
  sessionId: Type.Optional(Type.String({ format: "uuid" })),
  taskId: Type.Optional(Type.String({ format: "uuid" })),
});
export type DispatchQueueListQueryDto = Static<typeof DispatchQueueListQueryDtoSchema>;

export const DispatchQueueItemParamsDtoSchema = Type.Object({
  itemId: Type.String({ format: "uuid" }),
});
export type DispatchQueueItemParamsDto = Static<typeof DispatchQueueItemParamsDtoSchema>;

export const UpdateDispatchQueueItemDtoSchema = Type.Object({
  prompt: Type.String({ maxLength: 200_000, minLength: 1 }),
});
export type UpdateDispatchQueueItemDto = Static<typeof UpdateDispatchQueueItemDtoSchema>;
