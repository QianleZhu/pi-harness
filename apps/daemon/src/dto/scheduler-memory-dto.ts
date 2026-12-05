import { type Static, Type } from "typebox";
import { MAX_SCHEDULER_JOURNAL_LIMIT } from "../services/scheduler-memory-service.js";

export const SchedulerMemoryOverviewQueryDtoSchema = Type.Object({
  journalBefore: Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
  journalLimit: Type.Optional(Type.Integer({ maximum: MAX_SCHEDULER_JOURNAL_LIMIT, minimum: 1 })),
});
export type SchedulerMemoryOverviewQueryDto = Static<typeof SchedulerMemoryOverviewQueryDtoSchema>;

export const SchedulerMemoryFileQueryDtoSchema = Type.Object({
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
export type SchedulerMemoryFileQueryDto = Static<typeof SchedulerMemoryFileQueryDtoSchema>;

export const WriteSchedulerMemoryFileDtoSchema = Type.Object({
  content: Type.String({ maxLength: 524_288 }),
  expectedRevision: Type.Union([Type.String({ pattern: "^[a-f0-9]{64}$" }), Type.Null()]),
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
export type WriteSchedulerMemoryFileDto = Static<typeof WriteSchedulerMemoryFileDtoSchema>;

export const DeleteSchedulerMemoryFileQueryDtoSchema = Type.Object({
  expectedRevision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  sourceId: Type.String({ maxLength: 160, minLength: 1 }),
});
export type DeleteSchedulerMemoryFileQueryDto = Static<
  typeof DeleteSchedulerMemoryFileQueryDtoSchema
>;
