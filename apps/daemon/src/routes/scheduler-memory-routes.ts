import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { HarnessConfig } from "../config/index.js";
import { SchedulerMemoryController } from "../controllers/scheduler-memory-controller.js";
import {
  type DeleteSchedulerMemoryFileQueryDto,
  DeleteSchedulerMemoryFileQueryDtoSchema,
  type SchedulerMemoryFileQueryDto,
  SchedulerMemoryFileQueryDtoSchema,
  type SchedulerMemoryOverviewQueryDto,
  SchedulerMemoryOverviewQueryDtoSchema,
  type WriteSchedulerMemoryFileDto,
  WriteSchedulerMemoryFileDtoSchema,
} from "../dto/scheduler-memory-dto.js";
import type { SchedulerMemoryService } from "../services/scheduler-memory-service.js";
import { ApiErrorVoSchema } from "../vo/auth-vo.js";
import {
  SchedulerMemoryDocumentVoSchema,
  SchedulerMemoryOverviewVoSchema,
} from "../vo/scheduler-memory-vo.js";

export async function registerSchedulerMemoryRoutes(
  server: FastifyInstance,
  config: HarnessConfig,
  memory: SchedulerMemoryService,
): Promise<void> {
  const controller = new SchedulerMemoryController(config, memory);
  const errors = {
    400: ApiErrorVoSchema,
    403: ApiErrorVoSchema,
    404: ApiErrorVoSchema,
    409: ApiErrorVoSchema,
    500: ApiErrorVoSchema,
  };

  server.get<{ Querystring: SchedulerMemoryOverviewQueryDto }>(
    "/api/scheduler/memory",
    {
      schema: {
        querystring: SchedulerMemoryOverviewQueryDtoSchema,
        response: { 200: SchedulerMemoryOverviewVoSchema, ...errors },
      },
    },
    controller.getOverview,
  );

  server.get<{ Querystring: SchedulerMemoryFileQueryDto }>(
    "/api/scheduler/memory/file",
    {
      schema: {
        querystring: SchedulerMemoryFileQueryDtoSchema,
        response: { 200: SchedulerMemoryDocumentVoSchema, ...errors },
      },
    },
    controller.readFile,
  );

  server.put<{ Body: WriteSchedulerMemoryFileDto }>(
    "/api/scheduler/memory/file",
    {
      bodyLimit: 1024 * 1024,
      schema: {
        body: WriteSchedulerMemoryFileDtoSchema,
        response: { 200: SchedulerMemoryDocumentVoSchema, ...errors },
      },
    },
    controller.writeFile,
  );

  server.delete<{ Querystring: DeleteSchedulerMemoryFileQueryDto }>(
    "/api/scheduler/memory/file",
    {
      schema: {
        querystring: DeleteSchedulerMemoryFileQueryDtoSchema,
        response: { 204: Type.Null(), ...errors },
      },
    },
    controller.deleteFile,
  );
}
