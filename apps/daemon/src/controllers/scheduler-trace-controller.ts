import type { FastifyReply, FastifyRequest } from "fastify";
import type { SchedulerTraceDateParamsDto } from "../dto/scheduler-trace-dto.js";
import {
  SchedulerTraceErrorCode,
  type SchedulerTraceStore,
  SchedulerTraceStoreError,
} from "../storage/scheduler-trace-store.js";
import type { SchedulerTraceDatesVo, SchedulerTraceDayVo } from "../vo/scheduler-trace-vo.js";

export class SchedulerTraceController {
  public constructor(private readonly traces: SchedulerTraceStore) {}

  public listDates = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerTraceDatesVo> => {
    try {
      const dates = await this.traces.listDates();
      return { dates: [...dates] };
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  public getByDate = async (
    request: FastifyRequest<{ Params: SchedulerTraceDateParamsDto }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | SchedulerTraceDayVo> => {
    try {
      const record = await this.traces.loadByDate(request.params.date);
      return {
        date: record.date,
        summary: record.summary,
        truncatedTrailingLine: record.truncatedTrailingLine,
        turns: [...record.turns],
      };
    } catch (error: unknown) {
      return this.sendError(request, reply, error);
    }
  };

  private sendError(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof SchedulerTraceStoreError) {
      const status = error.code === SchedulerTraceErrorCode.INVALID_DATE ? 400 : 500;
      if (status === 500) {
        request.log.error({ err: error }, "Scheduler trace file is corrupted");
      }
      return reply.status(status).send({ code: error.code, message: error.message });
    }
    request.log.error({ err: error }, "Scheduler trace query failed");
    return reply.status(500).send({
      code: "SCHEDULER_TRACE_QUERY_FAILED",
      message: "调度 Trace 查询失败",
    });
  }
}
