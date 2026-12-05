import type { FastifyReply, FastifyRequest } from "fastify";
import type { HarnessConfig } from "../config/index.js";
import type {
  DeleteSchedulerMemoryFileQueryDto,
  SchedulerMemoryFileQueryDto,
  SchedulerMemoryOverviewQueryDto,
  WriteSchedulerMemoryFileDto,
} from "../dto/scheduler-memory-dto.js";
import {
  SchedulerMemoryErrorCode,
  type SchedulerMemoryService,
  SchedulerMemoryServiceError,
} from "../services/scheduler-memory-service.js";
import { isMutationRequestAllowed, rejectMutation } from "../utils/request-security.js";
import type {
  SchedulerMemoryDocumentVo,
  SchedulerMemoryOverviewVo,
} from "../vo/scheduler-memory-vo.js";

export class SchedulerMemoryController {
  public constructor(
    private readonly config: HarnessConfig,
    private readonly memory: SchedulerMemoryService,
  ) {}

  public getOverview = async (
    request: FastifyRequest<{ Querystring: SchedulerMemoryOverviewQueryDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerMemoryOverviewVo> => {
    try {
      const overview = await this.memory.getOverview({
        ...(request.query.journalBefore === undefined
          ? {}
          : { journalBefore: request.query.journalBefore }),
        ...(request.query.journalLimit === undefined
          ? {}
          : { journalLimit: request.query.journalLimit }),
      });
      return {
        ...overview,
        journal: {
          entries: [...overview.journal.entries],
          ...(overview.journal.nextBefore === undefined
            ? {}
            : { nextBefore: overview.journal.nextBefore }),
        },
        memories: [...overview.memories],
      };
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  public readFile = async (
    request: FastifyRequest<{ Querystring: SchedulerMemoryFileQueryDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerMemoryDocumentVo> => {
    try {
      return await this.memory.readFile(request.query.sourceId);
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  public writeFile = async (
    request: FastifyRequest<{ Body: WriteSchedulerMemoryFileDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerMemoryDocumentVo> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return await this.memory.writeFile(request.body);
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  public deleteFile = async (
    request: FastifyRequest<{ Querystring: DeleteSchedulerMemoryFileQueryDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      await this.memory.deleteFile({
        expectedRevision: request.query.expectedRevision,
        sourceId: request.query.sourceId,
      });
      return reply.status(204).send();
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  private sendError(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof SchedulerMemoryServiceError) {
      const status =
        error.code === SchedulerMemoryErrorCode.NOT_FOUND
          ? 404
          : error.code === SchedulerMemoryErrorCode.CONFLICT
            ? 409
            : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    request.log.error({ err: error }, "Scheduler memory operation failed");
    return reply.status(500).send({
      code: "SCHEDULER_MEMORY_OPERATION_FAILED",
      message: "调度记忆操作失败",
    });
  }
}
