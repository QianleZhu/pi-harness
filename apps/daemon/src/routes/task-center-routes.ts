import type { FastifyInstance } from "fastify";
import { TaskCenterEventsController } from "../controllers/task-center-events-controller.js";
import {
  type TaskCenterEventsQueryDto,
  TaskCenterEventsQueryDtoSchema,
} from "../dto/board-task-dto.js";
import type { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";

export async function registerTaskCenterRoutes(
  server: FastifyInstance,
  broker: TaskCenterEventBroker,
): Promise<void> {
  const controller = new TaskCenterEventsController(broker);

  server.get<{ Querystring: TaskCenterEventsQueryDto }>("/api/task-center/events", {
    schema: {
      querystring: TaskCenterEventsQueryDtoSchema,
    },
    handler: controller.stream,
  });
}
