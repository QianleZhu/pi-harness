import type { FastifyInstance } from "fastify";
import type { HarnessConfig } from "../config/index.js";
import { SchedulerController } from "../controllers/scheduler-controller.js";
import {
  type CreateSchedulerMessageDto,
  CreateSchedulerMessageDtoSchema,
  type ListSchedulerMessagesQueryDto,
  ListSchedulerMessagesQueryDtoSchema,
  type SchedulerCardParamsDto,
  SchedulerCardParamsDtoSchema,
} from "../dto/scheduler-dto.js";
import type { SchedulerService } from "../services/scheduler-service.js";
import { ApiErrorVoSchema } from "../vo/auth-vo.js";
import {
  SchedulerMessagePageVoSchema,
  SchedulerMessageVoSchema,
  SchedulerStateVoSchema,
} from "../vo/scheduler-vo.js";

export async function registerSchedulerRoutes(
  server: FastifyInstance,
  config: HarnessConfig,
  scheduler: SchedulerService,
): Promise<void> {
  const controller = new SchedulerController(config, scheduler);
  const errors = {
    400: ApiErrorVoSchema,
    403: ApiErrorVoSchema,
    404: ApiErrorVoSchema,
    500: ApiErrorVoSchema,
  };

  server.get(
    "/api/scheduler/state",
    {
      schema: {
        response: { 200: SchedulerStateVoSchema, ...errors },
      },
    },
    controller.getState,
  );

  server.get<{ Querystring: ListSchedulerMessagesQueryDto }>(
    "/api/scheduler/messages",
    {
      schema: {
        querystring: ListSchedulerMessagesQueryDtoSchema,
        response: { 200: SchedulerMessagePageVoSchema, ...errors },
      },
    },
    controller.listMessages,
  );

  server.post<{ Body: CreateSchedulerMessageDto }>(
    "/api/scheduler/messages",
    {
      schema: {
        body: CreateSchedulerMessageDtoSchema,
        response: { 200: SchedulerMessageVoSchema, ...errors },
      },
    },
    controller.createMessage,
  );

  server.post<{ Params: SchedulerCardParamsDto }>(
    "/api/scheduler/cards/:messageId/dismiss",
    {
      schema: {
        params: SchedulerCardParamsDtoSchema,
        response: { 200: SchedulerMessageVoSchema, ...errors },
      },
    },
    controller.dismissCard,
  );
}
