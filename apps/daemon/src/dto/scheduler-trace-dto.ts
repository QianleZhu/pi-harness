import { type Static, Type } from "typebox";

export const SchedulerTraceDateParamsDtoSchema = Type.Object({
  date: Type.String({ maxLength: 32, minLength: 1 }),
});
export type SchedulerTraceDateParamsDto = Static<typeof SchedulerTraceDateParamsDtoSchema>;
