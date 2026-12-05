import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { apiRequest } from "../../../api/request";
import {
  DispatchDeliveryMode,
  DispatchPriority,
  DispatchQueueStatus,
  DispatchSource,
} from "../constants/dispatch-queue";

export const DispatchQueueItemSchema = Type.Object({
  attachmentCount: Type.Integer({ minimum: 0 }),
  createdAt: Type.Integer({ minimum: 0 }),
  deliveryMode: Type.Union([
    Type.Literal(DispatchDeliveryMode.NEW_RUN),
    Type.Literal(DispatchDeliveryMode.FOLLOW_UP),
    Type.Literal(DispatchDeliveryMode.STEER),
  ]),
  dispatchedRunId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  handbackCount: Type.Integer({ minimum: 0 }),
  id: Type.String({ minLength: 1 }),
  originImMessageId: Type.Union([Type.String(), Type.Null()]),
  pauseReason: Type.Union([Type.String(), Type.Null()]),
  payloadJson: Type.String(),
  position: Type.Integer({ minimum: 0 }),
  priority: Type.Union([
    Type.Literal(DispatchPriority.NORMAL),
    Type.Literal(DispatchPriority.HUMAN_WAKE),
    Type.Literal(DispatchPriority.FORCE_NOW),
  ]),
  prompt: Type.String(),
  referenceCount: Type.Integer({ minimum: 0 }),
  rejectedSessionIds: Type.Array(Type.String()),
  sessionId: Type.String({ minLength: 1 }),
  source: Type.Union([
    Type.Literal(DispatchSource.SCHEDULER),
    Type.Literal(DispatchSource.USER_DIRECT),
    Type.Literal(DispatchSource.HANDBACK_RETRY),
    Type.Literal(DispatchSource.SYSTEM_REMINDER),
  ]),
  status: Type.Union([
    Type.Literal(DispatchQueueStatus.QUEUED),
    Type.Literal(DispatchQueueStatus.PAUSED),
    Type.Literal(DispatchQueueStatus.DISPATCHED),
    Type.Literal(DispatchQueueStatus.CANCELLED),
  ]),
  taskId: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
});

export const SlotSnapshotSchema = Type.Object({
  activeTaskIds: Type.Array(Type.String({ minLength: 1 })),
  activeTaskSessionCount: Type.Integer({ minimum: 0 }),
  activeTaskUsed: Type.Integer({ minimum: 0 }),
  directRunningSessionIds: Type.Array(Type.String({ minLength: 1 })),
  maxConcurrentTasks: Type.Integer({ minimum: 1 }),
  pausedCount: Type.Integer({ minimum: 0 }),
  pausedRestartCount: Type.Integer({ minimum: 0 }),
  queuedCount: Type.Integer({ minimum: 0 }),
  queuedTaskCount: Type.Integer({ minimum: 0 }),
  queuePaused: Type.Boolean(),
});

const DispatchQueueListSchema = Type.Object({
  items: Type.Array(DispatchQueueItemSchema),
  pausedRestartCount: Type.Integer({ minimum: 0 }),
  queuePaused: Type.Boolean(),
  slots: SlotSnapshotSchema,
});

const DispatchQueueRunNowSchema = Type.Object({
  item: DispatchQueueItemSchema,
  runId: Type.Optional(Type.String({ minLength: 1 })),
  slots: SlotSnapshotSchema,
  started: Type.Boolean(),
});

const DispatchQueueResumeAllSchema = Type.Object({
  queuePaused: Type.Boolean(),
  resumedCount: Type.Integer({ minimum: 0 }),
  slots: SlotSnapshotSchema,
});

export type DispatchQueueItem = Static<typeof DispatchQueueItemSchema>;
export type SlotSnapshot = Static<typeof SlotSnapshotSchema>;
export type DispatchQueueList = Static<typeof DispatchQueueListSchema>;
export type DispatchQueueRunNowResult = Static<typeof DispatchQueueRunNowSchema>;
export type DispatchQueueResumeAllResult = Static<typeof DispatchQueueResumeAllSchema>;

export interface DispatchQueueQueryFilter {
  includeResolved?: boolean;
  sessionId?: string;
  taskId?: string;
}

export async function listDispatchQueue(
  filter: DispatchQueueQueryFilter = {},
  signal?: AbortSignal,
): Promise<DispatchQueueList> {
  const params = new URLSearchParams();
  if (filter.sessionId !== undefined) params.set("sessionId", filter.sessionId);
  if (filter.taskId !== undefined) params.set("taskId", filter.taskId);
  if (filter.includeResolved) params.set("includeResolved", "true");
  const query = params.toString();
  const body = (await (
    await apiRequest(
      query ? `/api/dispatch-queue?${query}` : "/api/dispatch-queue",
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(DispatchQueueListSchema, body)) {
    throw new Error("daemon 返回了无效的待执行队列响应");
  }
  return body;
}

export async function resumeAllDispatchQueue(): Promise<DispatchQueueResumeAllResult> {
  const body = (await (
    await apiRequest("/api/dispatch-queue/resume-all", { method: "POST" })
  ).json()) as unknown;
  if (!Value.Check(DispatchQueueResumeAllSchema, body)) {
    throw new Error("daemon 返回了无效的队列恢复响应");
  }
  return body;
}

export async function updateDispatchQueueItem(
  itemId: string,
  prompt: string,
): Promise<DispatchQueueItem> {
  const body = (await (
    await apiRequest(`/api/dispatch-queue/${encodeURIComponent(itemId)}`, {
      body: JSON.stringify({ prompt }),
      method: "PATCH",
    })
  ).json()) as unknown;
  if (!Value.Check(DispatchQueueItemSchema, body)) {
    throw new Error("daemon 返回了无效的排队消息响应");
  }
  return body;
}

export async function runDispatchQueueItemNow(itemId: string): Promise<DispatchQueueRunNowResult> {
  const body = (await (
    await apiRequest(`/api/dispatch-queue/${encodeURIComponent(itemId)}/run-now`, {
      method: "POST",
    })
  ).json()) as unknown;
  if (!Value.Check(DispatchQueueRunNowSchema, body)) {
    throw new Error("daemon 返回了无效的立即执行响应");
  }
  return body;
}

export async function cancelDispatchQueueItem(itemId: string): Promise<void> {
  await apiRequest(`/api/dispatch-queue/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
  });
}
