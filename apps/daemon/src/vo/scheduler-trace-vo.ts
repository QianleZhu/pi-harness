import { type Static, Type } from "typebox";
import {
  SchedulerTraceDaySummarySchema,
  SchedulerTraceTurnSchema,
} from "../schemas/scheduler-trace.js";

export const SchedulerTraceDatesVoSchema = Type.Object({
  dates: Type.Array(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
});
export type SchedulerTraceDatesVo = Static<typeof SchedulerTraceDatesVoSchema>;

export const SchedulerTraceDayVoSchema = Type.Object({
  date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  summary: SchedulerTraceDaySummarySchema,
  truncatedTrailingLine: Type.Boolean(),
  turns: Type.Array(SchedulerTraceTurnSchema),
});
export type SchedulerTraceDayVo = Static<typeof SchedulerTraceDayVoSchema>;
