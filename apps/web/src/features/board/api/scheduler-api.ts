import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { apiRequest } from "../../../api/request";
import {
  SchedulerCardKind,
  SchedulerCardStatus,
  SchedulerMemoryStatus,
  SchedulerMessageRole,
  SchedulerTraceCompactionMode,
  SchedulerTraceStatus,
  SchedulerTraceStepKind,
  SchedulerTraceStepStatus,
} from "../constants/board-task";

const SchedulerMessageRoleSchema = Type.Union([
  Type.Literal(SchedulerMessageRole.USER),
  Type.Literal(SchedulerMessageRole.ASSISTANT),
  Type.Literal(SchedulerMessageRole.SYSTEM),
]);

const SchedulerCardKindSchema = Type.Union([
  Type.Literal(SchedulerCardKind.DISPATCH_RECEIPT),
  Type.Literal(SchedulerCardKind.APPROVAL_REQUEST),
  Type.Literal(SchedulerCardKind.INPUT_REQUEST),
  Type.Literal(SchedulerCardKind.TASK_CONFIRMATION),
  Type.Literal(SchedulerCardKind.TASK_FAILURE),
  Type.Literal(SchedulerCardKind.HANDBACK_ESCALATION),
  Type.Literal(SchedulerCardKind.QUEUE_PAUSED_NOTICE),
]);

const SchedulerCardStatusSchema = Type.Union([
  Type.Literal(SchedulerCardStatus.ACTIVE),
  Type.Literal(SchedulerCardStatus.RESOLVED),
  Type.Literal(SchedulerCardStatus.EXPIRED),
  Type.Literal(SchedulerCardStatus.DISMISSED),
]);

export const SchedulerMessageSchema = Type.Object({
  cardKind: Type.Union([SchedulerCardKindSchema, Type.Null()]),
  cardPayload: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
  cardRefId: Type.Union([Type.String(), Type.Null()]),
  cardStatus: Type.Union([SchedulerCardStatusSchema, Type.Null()]),
  createdAt: Type.Integer({ minimum: 0 }),
  id: Type.String(),
  localDate: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  mentionedTaskIds: Type.Array(Type.String()),
  replyToMessageId: Type.Union([Type.String(), Type.Null()]),
  role: SchedulerMessageRoleSchema,
  segmentId: Type.String(),
  seq: Type.Integer({ minimum: 1 }),
  text: Type.String(),
  traceTurnId: Type.Union([Type.String(), Type.Null()]),
  updatedAt: Type.Integer({ minimum: 0 }),
});

export const SchedulerMessagePageSchema = Type.Object({
  hasMore: Type.Boolean(),
  messages: Type.Array(SchedulerMessageSchema),
  oldestSeq: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
});

export const SchedulerStateSchema = Type.Object({
  activeSegmentId: Type.String(),
  isTyping: Type.Boolean(),
  latestSeq: Type.Integer({ minimum: 0 }),
});

const SchedulerTraceErrorSchema = Type.Object({
  code: Type.Optional(Type.String({ minLength: 1 })),
  message: Type.String(),
});

const SchedulerTraceUsageSchema = Type.Object({
  cacheReadTokens: Type.Integer({ minimum: 0 }),
  cacheWriteTokens: Type.Integer({ minimum: 0 }),
  costUsd: Type.Optional(Type.Number({ minimum: 0 })),
  inputTokens: Type.Integer({ minimum: 0 }),
  outputTokens: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
});

const SchedulerTraceInputSchema = Type.Object({
  imMessageId: Type.Optional(Type.String({ minLength: 1 })),
  inboxId: Type.String({ minLength: 1 }),
  kind: Type.String({ minLength: 1 }),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
  summary: Type.String(),
  taskId: Type.Optional(Type.String({ minLength: 1 })),
});

const SchedulerTraceContextSnapshotSchema = Type.Object({
  compactTaskCount: Type.Integer({ minimum: 0 }),
  compaction: Type.Union([
    Type.Literal(SchedulerTraceCompactionMode.NONE),
    Type.Literal(SchedulerTraceCompactionMode.MASK),
    Type.Literal(SchedulerTraceCompactionMode.SUMMARY),
  ]),
  didSplitContext: Type.Boolean(),
  estimatedPromptTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  loadedMemorySources: Type.Array(Type.String({ minLength: 1 })),
  workspaceCount: Type.Integer({ minimum: 0 }),
});

const SchedulerTraceStepSchema = Type.Object({
  detail: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  durationMs: Type.Integer({ minimum: 0 }),
  endedAt: Type.Integer({ minimum: 0 }),
  index: Type.Integer({ minimum: 0 }),
  kind: Type.Union([
    Type.Literal(SchedulerTraceStepKind.INPUT),
    Type.Literal(SchedulerTraceStepKind.MEMORY_LOAD),
    Type.Literal(SchedulerTraceStepKind.COMPACTION),
    Type.Literal(SchedulerTraceStepKind.MODEL_CALL),
    Type.Literal(SchedulerTraceStepKind.TOOL_CALL),
    Type.Literal(SchedulerTraceStepKind.ROUTE_DECISION),
    Type.Literal(SchedulerTraceStepKind.IM_REPLY),
  ]),
  label: Type.String({ minLength: 1 }),
  startedAt: Type.Integer({ minimum: 0 }),
  status: Type.Union([
    Type.Literal(SchedulerTraceStepStatus.OK),
    Type.Literal(SchedulerTraceStepStatus.ERROR),
  ]),
  stepId: Type.String({ minLength: 1 }),
});

const SchedulerTraceDispatchedTaskSchema = Type.Object({
  action: Type.String({ minLength: 1 }),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
  taskId: Type.String({ minLength: 1 }),
  taskTitle: Type.Optional(Type.String()),
});

export const SchedulerTraceTurnSchema = Type.Object({
  contextSnapshot: SchedulerTraceContextSnapshotSchema,
  dispatchedTasks: Type.Array(SchedulerTraceDispatchedTaskSchema),
  durationMs: Type.Integer({ minimum: 0 }),
  endedAt: Type.Integer({ minimum: 0 }),
  error: Type.Optional(SchedulerTraceErrorSchema),
  inputs: Type.Array(SchedulerTraceInputSchema),
  localDate: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  modelId: Type.String({ minLength: 1 }),
  providerId: Type.String({ minLength: 1 }),
  replyMessageIds: Type.Array(Type.String({ minLength: 1 })),
  segmentId: Type.String({ minLength: 1 }),
  startedAt: Type.Integer({ minimum: 0 }),
  status: Type.Union([
    Type.Literal(SchedulerTraceStatus.COMPLETED),
    Type.Literal(SchedulerTraceStatus.FAILED),
  ]),
  steps: Type.Array(SchedulerTraceStepSchema),
  thinkingLevel: Type.Optional(Type.String({ minLength: 1 })),
  turnId: Type.String({ minLength: 1 }),
  usage: SchedulerTraceUsageSchema,
});

const SchedulerTraceDaySummarySchema = Type.Object({
  completedTurns: Type.Integer({ minimum: 0 }),
  failedTurns: Type.Integer({ minimum: 0 }),
  totalDurationMs: Type.Integer({ minimum: 0 }),
  totalTokens: Type.Integer({ minimum: 0 }),
  totalTurns: Type.Integer({ minimum: 0 }),
});

const SchedulerTraceDatesSchema = Type.Object({
  dates: Type.Array(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
});

const SchedulerTraceDaySchema = Type.Object({
  date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  summary: SchedulerTraceDaySummarySchema,
  truncatedTrailingLine: Type.Boolean(),
  turns: Type.Array(SchedulerTraceTurnSchema),
});

export const SchedulerMemoryDocumentSchema = Type.Object({
  content: Type.String(),
  isProtected: Type.Boolean(),
  revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  sourceId: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
});

const SchedulerMemorySummarySchema = Type.Object({
  sourceId: Type.String({ minLength: 1 }),
  status: Type.Union([
    Type.Literal(SchedulerMemoryStatus.INDEXED),
    Type.Literal(SchedulerMemoryStatus.UNINDEXED),
    Type.Literal(SchedulerMemoryStatus.STALE),
    Type.Literal(SchedulerMemoryStatus.UNAVAILABLE),
  ]),
  summary: Type.String(),
  title: Type.String({ minLength: 1 }),
});

const SchedulerJournalEntrySummarySchema = Type.Object({
  date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  preview: Type.String(),
  sourceId: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
});

export const SchedulerMemoryOverviewSchema = Type.Object({
  index: Type.Union([
    Type.Object({
      revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      sourceId: Type.String({ minLength: 1 }),
    }),
    Type.Null(),
  ]),
  journal: Type.Object({
    entries: Type.Array(SchedulerJournalEntrySummarySchema),
    nextBefore: Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
  }),
  memories: Type.Array(SchedulerMemorySummarySchema),
  memoriesTruncated: Type.Boolean(),
  soul: Type.Object({
    initialized: Type.Boolean(),
    name: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    revision: Type.Union([Type.String({ pattern: "^[a-f0-9]{64}$" }), Type.Null()]),
    sourceId: Type.String({ minLength: 1 }),
    summary: Type.String(),
  }),
  userProfile: Type.Union([
    Type.Object({
      revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      sourceId: Type.String({ minLength: 1 }),
      summary: Type.String(),
    }),
    Type.Null(),
  ]),
});

export type SchedulerMessage = Static<typeof SchedulerMessageSchema>;
export type SchedulerMessagePage = Static<typeof SchedulerMessagePageSchema>;
export type SchedulerState = Static<typeof SchedulerStateSchema>;
export type SchedulerTraceStep = Static<typeof SchedulerTraceStepSchema>;
export type SchedulerTraceTurn = Static<typeof SchedulerTraceTurnSchema>;
export type SchedulerTraceDay = Static<typeof SchedulerTraceDaySchema>;
export type SchedulerMemoryDocument = Static<typeof SchedulerMemoryDocumentSchema>;
export type SchedulerMemorySummary = Static<typeof SchedulerMemorySummarySchema>;
export type SchedulerJournalEntrySummary = Static<typeof SchedulerJournalEntrySummarySchema>;
export type SchedulerMemoryOverview = Static<typeof SchedulerMemoryOverviewSchema>;

export interface SendSchedulerMessageInput {
  mentionedTaskIds?: readonly string[];
  replyToMessageId?: string | null;
  text: string;
}

export interface WriteSchedulerMemoryFileInput {
  content: string;
  expectedRevision: string | null;
  sourceId: string;
}

export function isSchedulerMessagePayload(value: unknown): value is SchedulerMessage {
  return Value.Check(SchedulerMessageSchema, value);
}

export function isSchedulerStatePayload(value: unknown): value is SchedulerState {
  return Value.Check(SchedulerStateSchema, value);
}

export async function getSchedulerState(signal?: AbortSignal): Promise<SchedulerState> {
  const body = (await (
    await apiRequest("/api/scheduler/state", signal ? { signal } : undefined)
  ).json()) as unknown;
  if (!Value.Check(SchedulerStateSchema, body)) {
    throw new Error("daemon 返回了无效的调度状态");
  }
  return body;
}

export async function listSchedulerMessages(
  options: { beforeSeq?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<SchedulerMessagePage> {
  const params = new URLSearchParams();
  if (options.beforeSeq !== undefined) params.set("beforeSeq", String(options.beforeSeq));
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const query = params.toString();
  const body = (await (
    await apiRequest(
      query ? `/api/scheduler/messages?${query}` : "/api/scheduler/messages",
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(SchedulerMessagePageSchema, body)) {
    throw new Error("daemon 返回了无效的调度消息列表");
  }
  return body;
}

export async function sendSchedulerMessage(
  input: SendSchedulerMessageInput,
): Promise<SchedulerMessage> {
  const body = (await (
    await apiRequest("/api/scheduler/messages", {
      body: JSON.stringify(input),
      method: "POST",
    })
  ).json()) as unknown;
  if (!Value.Check(SchedulerMessageSchema, body)) {
    throw new Error("daemon 返回了无效的调度消息");
  }
  return body;
}

export async function dismissSchedulerCard(messageId: string): Promise<SchedulerMessage> {
  const body = (await (
    await apiRequest(`/api/scheduler/cards/${encodeURIComponent(messageId)}/dismiss`, {
      method: "POST",
    })
  ).json()) as unknown;
  if (!Value.Check(SchedulerMessageSchema, body)) {
    throw new Error("daemon 返回了无效的卡片状态");
  }
  return body;
}

export async function listSchedulerTraceDates(signal?: AbortSignal): Promise<readonly string[]> {
  const body = (await (
    await apiRequest("/api/scheduler/traces/dates", signal ? { signal } : undefined)
  ).json()) as unknown;
  if (!Value.Check(SchedulerTraceDatesSchema, body)) {
    throw new Error("daemon 返回了无效的轨迹日期列表");
  }
  return body.dates;
}

export async function getSchedulerTraceDay(
  date: string,
  signal?: AbortSignal,
): Promise<SchedulerTraceDay> {
  const body = (await (
    await apiRequest(
      `/api/scheduler/traces/${encodeURIComponent(date)}`,
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(SchedulerTraceDaySchema, body)) {
    throw new Error("daemon 返回了无效的调度轨迹数据");
  }
  return body;
}

export async function getSchedulerMemoryOverview(
  options: { journalBefore?: string; journalLimit?: number } = {},
  signal?: AbortSignal,
): Promise<SchedulerMemoryOverview> {
  const params = new URLSearchParams();
  if (options.journalBefore) params.set("journalBefore", options.journalBefore);
  if (options.journalLimit !== undefined) params.set("journalLimit", String(options.journalLimit));
  const query = params.toString();
  const body = (await (
    await apiRequest(
      query ? `/api/scheduler/memory?${query}` : "/api/scheduler/memory",
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(SchedulerMemoryOverviewSchema, body)) {
    throw new Error("daemon 返回了无效的调度记忆概览");
  }
  return body;
}

export async function readSchedulerMemoryFile(
  sourceId: string,
  signal?: AbortSignal,
): Promise<SchedulerMemoryDocument> {
  const params = new URLSearchParams({ sourceId });
  const body = (await (
    await apiRequest(
      `/api/scheduler/memory/file?${params.toString()}`,
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(SchedulerMemoryDocumentSchema, body)) {
    throw new Error("daemon 返回了无效的调度记忆文件");
  }
  return body;
}

export async function writeSchedulerMemoryFile(
  input: WriteSchedulerMemoryFileInput,
): Promise<SchedulerMemoryDocument> {
  const body = (await (
    await apiRequest("/api/scheduler/memory/file", {
      body: JSON.stringify(input),
      method: "PUT",
    })
  ).json()) as unknown;
  if (!Value.Check(SchedulerMemoryDocumentSchema, body)) {
    throw new Error("daemon 返回了无效的调度记忆保存结果");
  }
  return body;
}

export async function deleteSchedulerMemoryFile(
  sourceId: string,
  expectedRevision: string,
): Promise<void> {
  const params = new URLSearchParams({ expectedRevision, sourceId });
  await apiRequest(`/api/scheduler/memory/file?${params.toString()}`, {
    method: "DELETE",
  });
}
