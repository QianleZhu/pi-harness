import type { FastifyReply, FastifyRequest } from "fastify";
import type { HarnessConfig } from "../config/index.js";
import type {
  CreateSchedulerMessageDto,
  ListSchedulerMessagesQueryDto,
  SchedulerCardParamsDto,
} from "../dto/scheduler-dto.js";
import { type SchedulerService, SchedulerServiceError } from "../services/scheduler-service.js";
import type { SchedulerMessageRecord } from "../storage/scheduler-repository.js";
import { isMutationRequestAllowed, rejectMutation } from "../utils/request-security.js";
import type {
  SchedulerMessagePageVo,
  SchedulerMessageVo,
  SchedulerStateVo,
} from "../vo/scheduler-vo.js";

function toSchedulerMessageVo(record: SchedulerMessageRecord): SchedulerMessageVo {
  return {
    cardKind: record.cardKind,
    cardPayload: record.cardPayload,
    cardRefId: record.cardRefId,
    cardStatus: record.cardStatus,
    createdAt: record.createdAt,
    id: record.id,
    localDate: record.localDate,
    mentionedTaskIds: [...record.mentionedTaskIds],
    replyToMessageId: record.replyToMessageId,
    role: record.role,
    segmentId: record.segmentId,
    seq: record.seq,
    text: record.text,
    traceTurnId: record.traceTurnId,
    updatedAt: record.updatedAt,
  };
}

export class SchedulerController {
  public constructor(
    private readonly config: HarnessConfig,
    private readonly scheduler: SchedulerService,
  ) {}

  public getState = async (): Promise<SchedulerStateVo> => {
    return this.scheduler.getState();
  };

  public listMessages = async (
    request: FastifyRequest<{ Querystring: ListSchedulerMessagesQueryDto }>,
  ): Promise<SchedulerMessagePageVo> => {
    const page = this.scheduler.listMessages({
      ...(request.query.beforeSeq === undefined ? {} : { beforeSeq: request.query.beforeSeq }),
      ...(request.query.limit === undefined ? {} : { limit: request.query.limit }),
    });
    return {
      hasMore: page.hasMore,
      messages: page.messages.map(toSchedulerMessageVo),
      oldestSeq: page.oldestSeq,
    };
  };

  public createMessage = async (
    request: FastifyRequest<{ Body: CreateSchedulerMessageDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerMessageVo> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      const created = this.scheduler.submitUserMessage({
        ...(request.body.mentionedTaskIds === undefined
          ? {}
          : { mentionedTaskIds: request.body.mentionedTaskIds }),
        ...(request.body.replyToMessageId === undefined
          ? {}
          : { replyToMessageId: request.body.replyToMessageId }),
        text: request.body.text,
      });
      return toSchedulerMessageVo(created);
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  public dismissCard = async (
    request: FastifyRequest<{ Params: SchedulerCardParamsDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerMessageVo> => {
    if (!isMutationRequestAllowed(this.config, request)) return rejectMutation(reply);
    try {
      const updated = this.scheduler.dismissCard(request.params.messageId);
      return toSchedulerMessageVo(updated);
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  private sendError(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof SchedulerServiceError) {
      const status =
        error.code === "SCHEDULER_CARD_NOT_FOUND" ||
        error.code === "SCHEDULER_REPLY_TARGET_NOT_FOUND"
          ? 404
          : 400;
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    request.log.error({ err: error }, "Scheduler request failed");
    return reply.status(500).send({
      code: "SCHEDULER_OPERATION_FAILED",
      message: "调度操作失败",
    });
  }
}
