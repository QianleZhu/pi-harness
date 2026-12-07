import type { ServerResponse } from "node:http";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { TaskCenterEventsQueryDto } from "../dto/board-task-dto.js";
import type {
  TaskCenterEvent,
  TaskCenterEventBroker,
  TaskCenterSnapshotReason,
} from "../sse/task-center-event-broker.js";

const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

function writeTaskCenterEvent(response: ServerResponse, event: TaskCenterEvent): void {
  response.write(`id: ${event.id}\n`);
  response.write(`event: ${event.type}\n`);
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function writeConnected(response: ServerResponse, currentSeq: number): void {
  response.write("event: connected\n");
  response.write(`data: ${JSON.stringify({ currentSeq })}\n\n`);
}

function writeSnapshotRequired(
  response: ServerResponse,
  currentSeq: number,
  reason: TaskCenterSnapshotReason,
): void {
  response.write("event: snapshot_required\n");
  response.write(`data: ${JSON.stringify({ currentSeq, reason })}\n\n`);
}

function readLastEventId(request: FastifyRequest): string | undefined {
  const value = request.headers["last-event-id"];
  return Array.isArray(value) ? value[0] : value;
}

export class TaskCenterEventsController {
  public constructor(private readonly broker: TaskCenterEventBroker) {}

  public stream = async (
    request: FastifyRequest<{ Querystring: TaskCenterEventsQueryDto }>,
    reply: FastifyReply,
  ): Promise<void> => {
    const pendingLiveEvents: TaskCenterEvent[] = [];
    let isReplaying = true;
    let lastSentSeq = 0;
    let isClosed = false;
    let heartbeat: NodeJS.Timeout | undefined;

    const close = () => {
      if (isClosed) return;
      isClosed = true;
      unsubscribe();
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (!reply.raw.destroyed) reply.raw.end();
    };

    const send = (event: TaskCenterEvent) => {
      if (isClosed || event.seq <= lastSentSeq) return;
      try {
        writeTaskCenterEvent(reply.raw, event);
        lastSentSeq = event.seq;
      } catch {
        close();
      }
    };

    const unsubscribe = this.broker.subscribe((event) => {
      if (isReplaying) pendingLiveEvents.push(event);
      else send(event);
    });

    try {
      reply.hijack();
      reply.raw.writeHead(200, {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
        "X-Accel-Buffering": "no",
      });
      reply.raw.write("retry: 2000\n\n");

      const queryAfterSeq = request.query.afterSeq;
      const lastEventId = readLastEventId(request);

      if (queryAfterSeq !== undefined) {
        const replay = this.broker.replay(queryAfterSeq);
        if (replay.snapshotRequired) {
          writeSnapshotRequired(reply.raw, replay.currentSeq, replay.reason ?? "gap");
          lastSentSeq = replay.currentSeq;
        } else {
          lastSentSeq = queryAfterSeq;
          for (const event of replay.events) send(event);
        }
      } else if (lastEventId !== undefined) {
        const resumedSeq = this.broker.findSeqByEventId(lastEventId);
        if (resumedSeq === null) {
          const currentSeq = this.broker.currentSeq;
          writeSnapshotRequired(reply.raw, currentSeq, "unknown_event_id");
          lastSentSeq = currentSeq;
        } else {
          const replay = this.broker.replay(resumedSeq);
          if (replay.snapshotRequired) {
            writeSnapshotRequired(reply.raw, replay.currentSeq, replay.reason ?? "gap");
            lastSentSeq = replay.currentSeq;
          } else {
            lastSentSeq = resumedSeq;
            for (const event of replay.events) send(event);
          }
        }
      } else {
        lastSentSeq = this.broker.currentSeq;
      }

      isReplaying = false;
      pendingLiveEvents.sort((left, right) => left.seq - right.seq);
      for (const event of pendingLiveEvents) send(event);
      pendingLiveEvents.length = 0;
      // 客户端在重放结束后请求快照，补回当前连接基线之前的变化。
      writeConnected(reply.raw, lastSentSeq);

      heartbeat = setInterval(() => {
        if (isClosed) return;
        try {
          reply.raw.write("data: heartbeat\n\n");
        } catch {
          close();
        }
      }, SSE_HEARTBEAT_INTERVAL_MS);
      heartbeat.unref();
      await new Promise<void>((resolve) => {
        const handleClose = () => {
          close();
          resolve();
        };
        request.raw.once("close", handleClose);
        reply.raw.once("close", handleClose);
        if (request.raw.destroyed || reply.raw.destroyed) {
          handleClose();
        }
      });
    } catch (error: unknown) {
      unsubscribe();
      if (!reply.raw.headersSent) {
        request.log.error({ err: error }, "Task center event stream failed to start");
        reply.status(500).send({
          code: "TASK_CENTER_EVENT_STREAM_FAILED",
          message: "无法建立任务中心事件流",
        });
        return;
      }
      request.log.warn({ err: error }, "Task center event stream closed unexpectedly");
    } finally {
      close();
    }
  };
}
