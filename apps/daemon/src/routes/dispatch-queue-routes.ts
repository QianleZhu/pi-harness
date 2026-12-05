import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { HarnessConfig } from "../config/index.js";
import { DispatchQueueController } from "../controllers/dispatch-queue-controller.js";
import {
  type DispatchQueueItemParamsDto,
  DispatchQueueItemParamsDtoSchema,
  type DispatchQueueListQueryDto,
  DispatchQueueListQueryDtoSchema,
  type UpdateDispatchQueueItemDto,
  UpdateDispatchQueueItemDtoSchema,
} from "../dto/dispatch-queue-dto.js";
import type { SessionSlotScheduler } from "../services/session-slot-scheduler.js";
import { ApiErrorVoSchema } from "../vo/auth-vo.js";
import {
  DispatchQueueItemVoSchema,
  DispatchQueueListVoSchema,
  DispatchQueueResumeAllVoSchema,
  DispatchQueueRunNowVoSchema,
} from "../vo/dispatch-queue-vo.js";

export async function registerDispatchQueueRoutes(
  server: FastifyInstance,
  config: HarnessConfig,
  scheduler: SessionSlotScheduler,
): Promise<void> {
  const controller = new DispatchQueueController(config, scheduler);
  const errors = {
    400: ApiErrorVoSchema,
    403: ApiErrorVoSchema,
    404: ApiErrorVoSchema,
    409: ApiErrorVoSchema,
    500: ApiErrorVoSchema,
  };

  server.get<{ Querystring: DispatchQueueListQueryDto }>(
    "/api/dispatch-queue",
    {
      schema: {
        querystring: DispatchQueueListQueryDtoSchema,
        response: { 200: DispatchQueueListVoSchema, ...errors },
      },
    },
    controller.list,
  );

  server.post(
    "/api/dispatch-queue/resume-all",
    {
      schema: {
        response: { 200: DispatchQueueResumeAllVoSchema, ...errors },
      },
    },
    controller.resumeAll,
  );

  server.patch<{ Body: UpdateDispatchQueueItemDto; Params: DispatchQueueItemParamsDto }>(
    "/api/dispatch-queue/:itemId",
    {
      schema: {
        body: UpdateDispatchQueueItemDtoSchema,
        params: DispatchQueueItemParamsDtoSchema,
        response: { 200: DispatchQueueItemVoSchema, ...errors },
      },
    },
    controller.update,
  );

  server.post<{ Params: DispatchQueueItemParamsDto }>(
    "/api/dispatch-queue/:itemId/run-now",
    {
      schema: {
        params: DispatchQueueItemParamsDtoSchema,
        response: { 200: DispatchQueueRunNowVoSchema, ...errors },
      },
    },
    controller.runNow,
  );

  server.delete<{ Params: DispatchQueueItemParamsDto }>(
    "/api/dispatch-queue/:itemId",
    {
      schema: {
        params: DispatchQueueItemParamsDtoSchema,
        response: { 204: Type.Null(), ...errors },
      },
    },
    controller.remove,
  );
}
