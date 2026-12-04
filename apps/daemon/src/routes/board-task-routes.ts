import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { HarnessConfig } from "../config/index.js";
import { BoardTaskController } from "../controllers/board-task-controller.js";
import {
  type BoardTaskListQueryDto,
  BoardTaskListQueryDtoSchema,
  type BoardTaskParamsDto,
  BoardTaskParamsDtoSchema,
  type DeleteBoardTaskQueryDto,
  DeleteBoardTaskQueryDtoSchema,
  type ReopenBoardTaskDto,
  ReopenBoardTaskDtoSchema,
  type RetryBoardTaskDto,
  RetryBoardTaskDtoSchema,
  type StopBoardTaskDto,
  StopBoardTaskDtoSchema,
  type UpdateBoardTaskDto,
  UpdateBoardTaskDtoSchema,
} from "../dto/board-task-dto.js";
import type { BoardTaskService } from "../services/board-task-service.js";
import { ApiErrorVoSchema } from "../vo/auth-vo.js";
import {
  BoardTaskDetailVoSchema,
  BoardTaskListVoSchema,
  BoardTaskVoSchema,
} from "../vo/board-task-vo.js";

/** 任务仅由调度 Agent 内部创建与关联，此处不暴露用户手动建任务的 POST /api/board-tasks。 */
export async function registerBoardTaskRoutes(
  server: FastifyInstance,
  config: HarnessConfig,
  tasks: BoardTaskService,
): Promise<void> {
  const controller = new BoardTaskController(config, tasks);
  const errors = {
    400: ApiErrorVoSchema,
    403: ApiErrorVoSchema,
    404: ApiErrorVoSchema,
    409: ApiErrorVoSchema,
  };

  server.get<{ Querystring: BoardTaskListQueryDto }>("/api/board-tasks", {
    schema: {
      querystring: BoardTaskListQueryDtoSchema,
      response: { 200: BoardTaskListVoSchema, ...errors },
    },
    handler: controller.list,
  });

  server.get<{ Params: BoardTaskParamsDto }>("/api/board-tasks/:taskId", {
    schema: {
      params: BoardTaskParamsDtoSchema,
      response: { 200: BoardTaskDetailVoSchema, ...errors },
    },
    handler: controller.get,
  });

  server.delete<{ Params: BoardTaskParamsDto; Querystring: DeleteBoardTaskQueryDto }>(
    "/api/board-tasks/:taskId",
    {
      schema: {
        params: BoardTaskParamsDtoSchema,
        querystring: DeleteBoardTaskQueryDtoSchema,
        response: { 204: Type.Null(), ...errors },
      },
      handler: controller.remove,
    },
  );

  server.patch<{ Body: UpdateBoardTaskDto; Params: BoardTaskParamsDto }>(
    "/api/board-tasks/:taskId",
    {
      schema: {
        body: UpdateBoardTaskDtoSchema,
        params: BoardTaskParamsDtoSchema,
        response: { 200: BoardTaskVoSchema, ...errors },
      },
      handler: controller.update,
    },
  );

  server.post<{ Body: ReopenBoardTaskDto; Params: BoardTaskParamsDto }>(
    "/api/board-tasks/:taskId/reopen",
    {
      schema: {
        body: ReopenBoardTaskDtoSchema,
        params: BoardTaskParamsDtoSchema,
        response: { 200: BoardTaskDetailVoSchema, ...errors },
      },
      handler: controller.reopen,
    },
  );

  server.post<{ Body: RetryBoardTaskDto | undefined; Params: BoardTaskParamsDto }>(
    "/api/board-tasks/:taskId/retry",
    {
      schema: {
        body: Type.Optional(RetryBoardTaskDtoSchema),
        params: BoardTaskParamsDtoSchema,
        response: { 200: BoardTaskDetailVoSchema, ...errors },
      },
      handler: controller.retry,
    },
  );

  server.post<{ Body: StopBoardTaskDto | undefined; Params: BoardTaskParamsDto }>(
    "/api/board-tasks/:taskId/stop",
    {
      schema: {
        body: Type.Optional(StopBoardTaskDtoSchema),
        params: BoardTaskParamsDtoSchema,
        response: { 200: BoardTaskDetailVoSchema, ...errors },
      },
      handler: controller.stop,
    },
  );
}
