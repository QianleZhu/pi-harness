import type { FastifyInstance } from "fastify";
import { SchedulerTraceController } from "../controllers/scheduler-trace-controller.js";
import {
  type SchedulerTraceDateParamsDto,
  SchedulerTraceDateParamsDtoSchema,
} from "../dto/scheduler-trace-dto.js";
import type { SchedulerTraceStore } from "../storage/scheduler-trace-store.js";
import { ApiErrorVoSchema } from "../vo/auth-vo.js";
import {
  SchedulerTraceDatesVoSchema,
  SchedulerTraceDayVoSchema,
} from "../vo/scheduler-trace-vo.js";

export async function registerSchedulerTraceRoutes(
  server: FastifyInstance,
  traces: SchedulerTraceStore,
): Promise<void> {
  const controller = new SchedulerTraceController(traces);
  const errors = {
    400: ApiErrorVoSchema,
    500: ApiErrorVoSchema,
  };

  server.get(
    "/api/scheduler/traces/dates",
    {
      schema: {
        response: { 200: SchedulerTraceDatesVoSchema, ...errors },
      },
    },
    controller.listDates,
  );

  server.get<{ Params: SchedulerTraceDateParamsDto }>(
    "/api/scheduler/traces/:date",
    {
      schema: {
        params: SchedulerTraceDateParamsDtoSchema,
        response: { 200: SchedulerTraceDayVoSchema, ...errors },
      },
    },
    controller.getByDate,
  );
}
