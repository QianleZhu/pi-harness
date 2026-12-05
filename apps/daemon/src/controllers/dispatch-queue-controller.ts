import type { FastifyReply, FastifyRequest } from "fastify";
import type { HarnessConfig } from "../config/index.js";
import type {
  DispatchQueueItemParamsDto,
  DispatchQueueListQueryDto,
  UpdateDispatchQueueItemDto,
} from "../dto/dispatch-queue-dto.js";
import { ProviderServiceError } from "../services/provider-service.js";
import { SessionServiceError } from "../services/session-service.js";
import {
  DispatchQueueErrorCode,
  DispatchQueueServiceError,
  type SessionSlotScheduler,
  type SlotSnapshot,
} from "../services/session-slot-scheduler.js";
import { toDispatchQueueItemVo } from "../utils/dispatch-queue-payload.js";
import { isMutationRequestAllowed, rejectMutation } from "../utils/request-security.js";
import type {
  DispatchQueueItemVo,
  DispatchQueueListVo,
  DispatchQueueResumeAllVo,
  DispatchQueueRunNowVo,
  SlotSnapshotVo,
} from "../vo/dispatch-queue-vo.js";

/** 将调度器内部的只读槽位快照转换为可序列化的 HTTP 响应 VO。 */
function toSlotSnapshotVo(snapshot: SlotSnapshot): SlotSnapshotVo {
  return {
    ...snapshot,
    activeTaskIds: [...snapshot.activeTaskIds],
    directRunningSessionIds: [...snapshot.directRunningSessionIds],
  };
}

export class DispatchQueueController {
  public constructor(
    private readonly config: HarnessConfig,
    private readonly scheduler: SessionSlotScheduler,
  ) {}

  /** 查询待执行队列列表及当前并发槽位快照（支持按 sessionId、taskId 与是否含已结束项筛选）。 */
  public list = (
    request: FastifyRequest<{ Querystring: DispatchQueueListQueryDto }>,
  ): DispatchQueueListVo => {
    const result = this.scheduler.listQueue({
      ...(request.query.includeResolved === undefined
        ? {}
        : { includeResolved: request.query.includeResolved }),
      ...(request.query.sessionId === undefined ? {} : { sessionId: request.query.sessionId }),
      ...(request.query.taskId === undefined ? {} : { taskId: request.query.taskId }),
    });
    return {
      items: result.items.map(toDispatchQueueItemVo),
      pausedRestartCount: result.pausedRestartCount,
      queuePaused: result.queuePaused,
      slots: toSlotSnapshotVo(result.slots),
    };
  };

  /** 解除 daemon 重启暂停态，批量恢复因重启暂停的排队项并触发调度发车。 */
  public resumeAll = (
    request: FastifyRequest,
    reply: FastifyReply,
  ): DispatchQueueResumeAllVo | FastifyReply => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    const result = this.scheduler.resumeAllPaused();
    return {
      queuePaused: result.queuePaused,
      resumedCount: result.resumedCount,
      slots: toSlotSnapshotVo(result.slots),
    };
  };

  /** 修改单条排队中或已暂停消息的正文内容。 */
  public update = (
    request: FastifyRequest<{
      Body: UpdateDispatchQueueItemDto;
      Params: DispatchQueueItemParamsDto;
    }>,
    reply: FastifyReply,
  ): DispatchQueueItemVo | FastifyReply => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      return toDispatchQueueItemVo(
        this.scheduler.updateItem(request.params.itemId, request.body.prompt),
      );
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  /** 将单条排队消息脱离队列直接独立执行，不重排其余排队项、全程不占 Task 槽位（会话运行中时返回 409）。 */
  public runNow = async (
    request: FastifyRequest<{ Params: DispatchQueueItemParamsDto }>,
    reply: FastifyReply,
  ): Promise<DispatchQueueRunNowVo | FastifyReply> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      const result = await this.scheduler.runNow(request.params.itemId);
      return {
        item: toDispatchQueueItemVo(result.item),
        ...(result.runId === undefined ? {} : { runId: result.runId }),
        slots: toSlotSnapshotVo(result.slots),
        started: result.started,
      };
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  /** 取消单条尚未执行的排队消息。 */
  public remove = (
    request: FastifyRequest<{ Params: DispatchQueueItemParamsDto }>,
    reply: FastifyReply,
  ): FastifyReply => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      this.scheduler.cancelItem(request.params.itemId);
      return reply.status(204).send();
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  /** 将领域服务异常映射为统一的 HTTP 状态码与安全错误响应。 */
  private sendError(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof DispatchQueueServiceError) {
      const status =
        error.code === DispatchQueueErrorCode.NOT_FOUND
          ? 404
          : error.code === DispatchQueueErrorCode.NOT_EDITABLE ||
              error.code === DispatchQueueErrorCode.SESSION_RUNNING ||
              error.code === DispatchQueueErrorCode.SESSION_REJECTED
            ? 409
            : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    if (error instanceof SessionServiceError) {
      const status =
        error.code === "SESSION_NOT_FOUND" ? 404 : error.code === "SESSION_BUSY" ? 409 : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    if (error instanceof ProviderServiceError) {
      const status =
        error.code === "PROVIDER_NOT_FOUND" ? 404 : error.code === "PROVIDER_IN_USE" ? 409 : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    request.log.error({ err: error }, "Dispatch queue operation failed");
    return reply.status(500).send({
      code: "DISPATCH_QUEUE_OPERATION_FAILED",
      message: "待执行队列操作失败",
    });
  }
}
