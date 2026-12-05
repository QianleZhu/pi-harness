import type { FastifyReply, FastifyRequest } from "fastify";
import type { HarnessConfig } from "../config/index.js";
import type {
  BoardTaskListQueryDto,
  BoardTaskParamsDto,
  DeleteBoardTaskQueryDto,
  ReopenBoardTaskDto,
  RetryBoardTaskDto,
  StopBoardTaskDto,
  UpdateBoardTaskDto,
} from "../dto/board-task-dto.js";
import {
  type BoardTaskDetailView,
  BoardTaskErrorCode,
  type BoardTaskService,
  BoardTaskServiceError,
  type BoardTaskView,
} from "../services/board-task-service.js";
import { ProviderServiceError } from "../services/provider-service.js";
import { SessionServiceError } from "../services/session-service.js";
import { toDispatchQueueItemVo } from "../utils/dispatch-queue-payload.js";
import { isMutationRequestAllowed, rejectMutation } from "../utils/request-security.js";
import type { BoardTaskDetailVo, BoardTaskVo } from "../vo/board-task-vo.js";

function toBoardTaskVo(task: BoardTaskView): BoardTaskVo {
  return {
    ...task,
    sessions: task.sessions.map((session) => ({
      ...session,
      lastReportArtifacts:
        session.lastReportArtifacts === null ? null : [...session.lastReportArtifacts],
    })),
  };
}

function toBoardTaskDetailVo(task: BoardTaskDetailView): BoardTaskDetailVo {
  return {
    ...toBoardTaskVo(task),
    pendingApprovals: task.pendingApprovals.map((approval) => {
      const { commandPrefix, ...rest } = approval;
      return commandPrefix === undefined ? rest : { ...rest, commandPrefix: [...commandPrefix] };
    }),
    pendingInputs: [...task.pendingInputs],
    queueItems: task.queueItems.map(toDispatchQueueItemVo),
  };
}

export class BoardTaskController {
  public constructor(
    private readonly config: HarnessConfig,
    private readonly tasks: BoardTaskService,
  ) {}

  public list = async (
    request: FastifyRequest<{ Querystring: BoardTaskListQueryDto }>,
  ): Promise<readonly BoardTaskVo[]> => {
    const { includeArchived, q, status, workspaceId } = request.query;
    const tasks = await this.tasks.list({
      ...(includeArchived === undefined ? {} : { includeArchived }),
      ...(q === undefined ? {} : { query: q }),
      ...(status === undefined ? {} : { status }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
    });
    return tasks.map(toBoardTaskVo);
  };

  public get = async (
    request: FastifyRequest<{ Params: BoardTaskParamsDto }>,
    reply: FastifyReply,
  ): Promise<BoardTaskDetailVo | FastifyReply> => {
    try {
      return toBoardTaskDetailVo(await this.tasks.get(request.params.taskId));
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  public remove = (
    request: FastifyRequest<{ Params: BoardTaskParamsDto; Querystring: DeleteBoardTaskQueryDto }>,
    reply: FastifyReply,
  ): FastifyReply => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      this.tasks.delete(request.params.taskId, {
        ...(request.query.confirmDiscardWorktree === undefined
          ? {}
          : { confirmDiscardWorktree: request.query.confirmDiscardWorktree }),
      });
      return reply.status(204).send();
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  public update = async (
    request: FastifyRequest<{ Body: UpdateBoardTaskDto; Params: BoardTaskParamsDto }>,
    reply: FastifyReply,
  ): Promise<BoardTaskVo | FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return toBoardTaskVo(await this.tasks.update(request.params.taskId, request.body));
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  public reopen = async (
    request: FastifyRequest<{ Body: ReopenBoardTaskDto; Params: BoardTaskParamsDto }>,
    reply: FastifyReply,
  ): Promise<BoardTaskDetailVo | FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return toBoardTaskDetailVo(await this.tasks.reopen(request.params.taskId, request.body));
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  public retry = async (
    request: FastifyRequest<{ Body: RetryBoardTaskDto | undefined; Params: BoardTaskParamsDto }>,
    reply: FastifyReply,
  ): Promise<BoardTaskDetailVo | FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return toBoardTaskDetailVo(await this.tasks.retry(request.params.taskId, request.body ?? {}));
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  public stop = async (
    request: FastifyRequest<{ Body: StopBoardTaskDto | undefined; Params: BoardTaskParamsDto }>,
    reply: FastifyReply,
  ): Promise<BoardTaskDetailVo | FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return toBoardTaskDetailVo(await this.tasks.stop(request.params.taskId, request.body ?? {}));
    } catch (error: unknown) {
      return this.sendError(reply, error);
    }
  };

  private sendError(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof BoardTaskServiceError) {
      const status =
        error.code === BoardTaskErrorCode.NOT_FOUND
          ? 404
          : error.code === BoardTaskErrorCode.RUN_CONFLICT ||
              error.code === BoardTaskErrorCode.WORKTREE_UNMERGED
            ? 409
            : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    if (error instanceof SessionServiceError) {
      const status =
        error.code === "SESSION_NOT_FOUND" || error.code === "RUN_NOT_FOUND"
          ? 404
          : error.code === "SESSION_BUSY"
            ? 409
            : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    if (error instanceof ProviderServiceError) {
      const status =
        error.code === "PROVIDER_NOT_FOUND" ? 404 : error.code === "PROVIDER_IN_USE" ? 409 : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    throw error;
  }
}
