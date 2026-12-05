import { type Static, Type } from "typebox";
import { SchedulerMemoryStatus } from "../schemas/board-task.js";

export const SchedulerMemoryDocumentVoSchema = Type.Object({
  content: Type.String(),
  isProtected: Type.Boolean(),
  revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  sourceId: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
});
export type SchedulerMemoryDocumentVo = Static<typeof SchedulerMemoryDocumentVoSchema>;

const SchedulerMemorySummaryVoSchema = Type.Object({
  sourceId: Type.String({ minLength: 1 }),
  status: Type.Union([
    Type.Literal(SchedulerMemoryStatus.INDEXED),
    Type.Literal(SchedulerMemoryStatus.UNINDEXED),
    Type.Literal(SchedulerMemoryStatus.STALE),
    Type.Literal(SchedulerMemoryStatus.UNAVAILABLE),
  ]),
  summary: Type.String(),
  title: Type.String({ minLength: 1 }),
});

const SchedulerJournalEntrySummaryVoSchema = Type.Object({
  date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  preview: Type.String(),
  sourceId: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
});

export const SchedulerMemoryOverviewVoSchema = Type.Object({
  index: Type.Union([
    Type.Object({
      revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      sourceId: Type.String({ minLength: 1 }),
    }),
    Type.Null(),
  ]),
  journal: Type.Object({
    entries: Type.Array(SchedulerJournalEntrySummaryVoSchema),
    nextBefore: Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
  }),
  memories: Type.Array(SchedulerMemorySummaryVoSchema),
  memoriesTruncated: Type.Boolean(),
  soul: Type.Object({
    initialized: Type.Boolean(),
    name: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    revision: Type.Union([Type.String({ pattern: "^[a-f0-9]{64}$" }), Type.Null()]),
    sourceId: Type.String({ minLength: 1 }),
    summary: Type.String(),
  }),
  userProfile: Type.Union([
    Type.Object({
      revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      sourceId: Type.String({ minLength: 1 }),
      summary: Type.String(),
    }),
    Type.Null(),
  ]),
});
export type SchedulerMemoryOverviewVo = Static<typeof SchedulerMemoryOverviewVoSchema>;
