import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import {
  DREAMING_SCRATCHPAD_NAME_PATTERN,
  DREAMING_WIKI_NAME_PATTERN,
  DreamingFindingKind,
  type DreamingMemoryChange,
  type DreamingScratchpadStore,
  type DreamingSessionFinding,
  type DreamingSessionGlobalCandidate,
  type DreamingSessionReviewReport,
  type GlobalDreamingCandidate,
  MemoryEvidenceStatus,
  type MemoryRevision,
  type MemoryRevisionSource,
  type ProvisionalMemory,
} from "../dreaming.js";
import type { MemoryRepository, MemoryService } from "../memory-service.js";
import { SEARCH_MEMORIES_TOOL_NAME } from "../memory-tools.js";
import { resolveDreamingRevision } from "../utils/dreaming-revision.js";

// 只依赖事件的可序列化结构，避免 memory 包反向依赖 agent-runtime。
export interface DreamingEvent {
  id: string;
  seq: number;
  sessionId: string;
  runId?: string;
  timestamp: number;
  type: string;
  data: unknown;
}

export interface DreamingRunReadProgress {
  nextOffset: number | null;
  readCount: number;
  status: "unread" | "in_progress" | "done";
  total: number;
}

export interface DreamingEventSourceRef {
  eventId: string;
  eventSeq: number;
  runId: string;
  sessionId: string;
}

const EvidenceSchema = Type.Union(
  Object.values(MemoryEvidenceStatus).map((value) => Type.Literal(value)),
);
const FindingKindSchema = Type.Union(
  Object.values(DreamingFindingKind).map((value) => Type.Literal(value)),
);
const SearchSchema = Type.Object({
  limit: Type.Optional(Type.Integer({ maximum: 50, minimum: 1 })),
  query: Type.String({ minLength: 1, maxLength: 500 }),
});
const ListMemoriesSchema = Type.Object({
  limit: Type.Optional(Type.Integer({ maximum: 50, minimum: 1 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
});
const ReadMemorySchema = Type.Object({
  memoryId: Type.String(),
  revision: Type.Optional(Type.Integer({ minimum: 1 })),
});
const ReadEventSchema = Type.Object({
  eventId: Type.String(),
  runId: Type.String(),
});
const ReadRunSchema = Type.Object({
  limit: Type.Optional(Type.Integer({ maximum: 40, minimum: 1 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  runId: Type.String(),
});
const ListRunsSchema = Type.Object({});
const ListProvisionalSchema = Type.Object({});
const ReadWikiSchema = Type.Object({ name: Type.Optional(Type.String()) });
const ReadContextSchema = Type.Object({});
const WriteContextSchema = Type.Object({
  content: Type.String({ maxLength: 2000 }),
});
const DraftSchema = Type.Object({
  memoryId: Type.Union([Type.String(), Type.Null()]),
  content: Type.String({ minLength: 1, maxLength: 500 }),
  applicability: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
  evidenceStatus: EvidenceSchema,
  eventIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    minItems: 1,
    maxItems: 30,
  }),
});
const WriteWikiSchema = Type.Object({
  name: Type.String(),
  content: Type.String({ maxLength: 40000 }),
});
const DeleteWikiSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80 }),
});
const ValidateDraftsSchema = Type.Object({});
const ListDraftsSchema = Type.Object({});
const GlobalCandidateSchema = Type.Object({
  content: Type.String({ minLength: 1, maxLength: 500 }),
  applicability: Type.Union([Type.String({ minLength: 1, maxLength: 500 }), Type.Null()]),
  evidence: Type.String({ minLength: 1, maxLength: 1000 }),
  eventIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    minItems: 1,
    maxItems: 30,
  }),
});
const ReviewSessionSchema = Type.Object({
  sessionId: Type.String({ minLength: 1, maxLength: 128 }),
  focus: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
});
const RecordFindingSchema = Type.Object({
  kind: FindingKindSchema,
  targetMemoryId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  provisionalId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  summary: Type.String({ minLength: 1, maxLength: 600 }),
  applicability: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
  evidenceStatus: EvidenceSchema,
  eventIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    minItems: 0,
    maxItems: 30,
  }),
  suggestion: Type.String({ minLength: 1, maxLength: 600 }),
});
const UpdateFindingSchema = Type.Object({
  findingId: Type.String({ minLength: 1, maxLength: 128 }),
  kind: Type.Optional(FindingKindSchema),
  targetMemoryId: Type.Optional(
    Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  ),
  provisionalId: Type.Optional(
    Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  ),
  summary: Type.Optional(Type.String({ minLength: 1, maxLength: 600 })),
  applicability: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
  evidenceStatus: Type.Optional(EvidenceSchema),
  eventIds: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
      minItems: 0,
      maxItems: 30,
    }),
  ),
  suggestion: Type.Optional(Type.String({ minLength: 1, maxLength: 600 })),
});
const RemoveFindingSchema = Type.Object({
  findingId: Type.String({ minLength: 1, maxLength: 128 }),
});
const ListFindingsSchema = Type.Object({});
const RemoveGlobalCandidateSchema = Type.Object({
  candidateId: Type.String({ minLength: 1, maxLength: 128 }),
});
const ListGlobalCandidatesSchema = Type.Object({});
const WriteScratchpadSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80 }),
  content: Type.String({ maxLength: 16000 }),
});
const ReadScratchpadSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80 }),
});
const ListScratchpadSchema = Type.Object({});
const RemoveScratchpadSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80 }),
});

// 单页预算控制在 projectContext 的 8,192 字符裁剪阈值以下，避免当前页被提前截断丢失 eventId。
const EVENT_PAGE_CHARACTERS = 7_000;
const MAX_EVENT_CHARACTERS = 6_500;
// 只读工具不设总次数上限；仅在连续重复调用完全相同参数时拦截死循环。
const MAX_CONSECUTIVE_IDENTICAL_CALLS = 6;
const MAX_WRITE_CALLS = 120;
const MAX_SESSION_REVIEWS = 50;
const MAX_FINDINGS_PER_SESSION = 80;
const MAX_GLOBAL_CANDIDATES = 30;
const MAX_SCRATCHPAD_FILES = 20;

function stripCodeForLinkCheck(text: string): string {
  return text
    .replaceAll(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm, "")
    .replaceAll(/`+[^`\n]*`+/g, "");
}

function normalizeMemoryText(content: string): string {
  return content.trim().replaceAll(/\s+/g, " ").toLocaleLowerCase();
}

function isDirectoryOnlyIndex(index: string): boolean {
  for (const rawLine of index.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,3}\s+\S/.test(line)) continue;
    if (/^暂无主题[。.]?$/.test(line)) continue;
    if (/^(?:[-*]|\d+\.)\s+.*\[[^\]\n]+\]\([^\s)]+\.md(?:#[^)]*)?\)/.test(line)) continue;
    return false;
  }
  return true;
}

// 校验整理 Agent 提交的工具参数。
function validateToolInput<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw new Error("Invalid Dreaming tool input");
  return value as Static<T>;
}

// 把工具结果转换为模型可读取的文本。
function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value };
}

// 截断单个事件，避免单次工具输出超出上下文预算。
function projectEvent(event: DreamingEvent, projectEventData: (data: unknown) => unknown): unknown {
  const projected = projectEventData(event.data) ?? null;
  const data = JSON.stringify(projected);
  return {
    id: event.id,
    seq: event.seq,
    type: event.type,
    data:
      data.length > MAX_EVENT_CHARACTERS
        ? `${data.slice(0, MAX_EVENT_CHARACTERS)}...[truncated]`
        : projected,
  };
}

function stableSignature(toolName: string, value: unknown): string {
  try {
    return `${toolName}:${JSON.stringify(value) ?? ""}`;
  } catch {
    return toolName;
  }
}

interface GuardOptions {
  onLimit: (reason: string) => void;
  onToolCall?: (info: { calls: number; toolName: string }) => void;
  signal: AbortSignal;
}

// 只读工具不限总次数，仅检测连续重复死循环；写入与派发工具保留有界配额。
function createCallGuard(options: GuardOptions) {
  let totalCalls = 0;
  let writeCalls = 0;
  let reviewCalls = 0;
  let lastSignature = "";
  let consecutiveSame = 0;

  const track = (toolName: string, value: unknown, kind: "read" | "write" | "review") => {
    options.signal.throwIfAborted();
    totalCalls += 1;
    options.onToolCall?.({ calls: totalCalls, toolName });

    const signature = stableSignature(toolName, value);
    if (signature === lastSignature) {
      consecutiveSame += 1;
      if (consecutiveSame >= MAX_CONSECUTIVE_IDENTICAL_CALLS) {
        const message = `Dreaming tool loop detected on ${toolName}`;
        options.onLimit(message);
        throw new Error(message);
      }
    } else {
      lastSignature = signature;
      consecutiveSame = 1;
    }

    if (kind === "write") {
      writeCalls += 1;
      if (writeCalls > MAX_WRITE_CALLS) {
        const message = "Dreaming write tool limit exceeded";
        options.onLimit(message);
        throw new Error(message);
      }
    } else if (kind === "review") {
      reviewCalls += 1;
      if (reviewCalls > MAX_SESSION_REVIEWS) {
        const message = "Dreaming session review limit exceeded";
        options.onLimit(message);
        throw new Error(message);
      }
    }
  };

  return { track };
}

interface SharedReadToolOptions {
  allowed: Map<string, DreamingEventSourceRef>;
  changes?: readonly DreamingMemoryChange[];
  context: { content: string };
  dreaming: {
    findRevision(memoryId: string, revision: number): MemoryRevision | null;
    listSources(memoryId: string, revision: number): MemoryRevisionSource[];
  };
  events: {
    load(sessionId: string, signal?: AbortSignal): Promise<{ events: readonly DreamingEvent[] }>;
  };
  files: ReadonlyMap<string, string>;
  memories: MemoryService;
  memoryStore: Pick<MemoryRepository, "find" | "list">;
  projectEventData: (data: unknown) => unknown;
  projectRunEventData?: (data: unknown) => unknown;
  provisionalMemories: readonly ProvisionalMemory[];
  readEvents: Set<string>;
  readProgress: Map<string, DreamingRunReadProgress>;
  readRuns: Set<string>;
  runs: ReadonlyMap<string, readonly DreamingEvent[]>;
  sessions: { find(sessionId: string): { workspaceId: string } | null };
  signal: AbortSignal;
  track: (toolName: string, value: unknown, kind: "read" | "write" | "review") => void;
  workspaceId: string;
}

// 构造四层只读记忆与原始日志读取工具（供 Session 子 Agent 与主 Agent 裁决复用，读取不限次）。
function createReadOnlyDreamingTools(options: SharedReadToolOptions): AgentTool[] {
  const {
    allowed,
    changes,
    context,
    dreaming,
    events,
    files,
    memories,
    memoryStore,
    projectEventData,
    projectRunEventData = projectEventData,
    provisionalMemories,
    readEvents,
    readProgress,
    readRuns,
    runs,
    sessions,
    signal,
    track,
    workspaceId,
  } = options;

  for (const [runId, runEvents] of runs) {
    if (!readProgress.has(runId)) {
      readProgress.set(runId, {
        nextOffset: runEvents.length > 0 ? 0 : null,
        readCount: 0,
        status: runEvents.length > 0 ? "unread" : "done",
        total: runEvents.length,
      });
    }
    for (const event of runEvents) {
      allowed.set(event.id, {
        eventId: event.id,
        eventSeq: event.seq,
        runId,
        sessionId: event.sessionId,
      });
    }
  }

  return [
    {
      name: "list_runs",
      label: "List runs",
      description:
        "List every eligible run assigned to this agent, with session id, event count, and exact read progress.",
      executionMode: "sequential",
      parameters: ListRunsSchema,
      execute: async (_id, value) => {
        track("list_runs", value, "read");
        validateToolInput(ListRunsSchema, value);
        return result(
          [...runs].map(([runId, runEvents]) => {
            const progress = readProgress.get(runId);
            return {
              eventCount: runEvents.length,
              nextOffset: progress?.nextOffset ?? (runEvents.length > 0 ? 0 : null),
              readEventsCount: progress?.readCount ?? 0,
              runId,
              sessionId: runEvents[0]?.sessionId ?? null,
              status: progress?.status ?? (readRuns.has(runId) ? "done" : "unread"),
            };
          }),
        );
      },
    },
    {
      name: "list_provisional_memories",
      label: "List provisional memories",
      description: "List pending provisional memories claimed for auditing.",
      executionMode: "sequential",
      parameters: ListProvisionalSchema,
      execute: async (_id, value) => {
        track("list_provisional_memories", value, "read");
        validateToolInput(ListProvisionalSchema, value);
        return result(
          provisionalMemories.map((item) => ({
            id: item.id,
            sessionId: item.sessionId,
            runId: item.runId,
            inBatchRuns: runs.has(item.runId),
            content: item.content,
            applicability: item.applicability,
            evidenceStatus: item.evidenceStatus,
            createdAt: item.createdAt,
          })),
        );
      },
    },
    {
      name: "read_run",
      label: "Read run events",
      description:
        "Read one eligible run's persisted events in pages. Use offset to continue; stop when nextOffset is null.",
      executionMode: "sequential",
      parameters: ReadRunSchema,
      execute: async (_id, value) => {
        track("read_run", value, "read");
        const args = validateToolInput(ReadRunSchema, value);
        const runEvents = runs.get(args.runId);
        if (!runEvents) throw new Error("Run not found");
        readRuns.add(args.runId);
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const page: unknown[] = [];
        let characters = 0;
        for (let index = offset; index < runEvents.length && page.length < limit; index += 1) {
          const event = runEvents[index];
          if (!event) break;
          const projected = projectEvent(event, projectRunEventData);
          const size = JSON.stringify(projected).length;
          if (page.length > 0 && characters + size > EVENT_PAGE_CHARACTERS) break;
          page.push(projected);
          readEvents.add(event.id);
          characters += size;
        }
        const nextOffset = offset + page.length;
        const resolvedNextOffset = nextOffset < runEvents.length ? nextOffset : null;
        const prev = readProgress.get(args.runId);
        const maxCovered = Math.max(prev?.readCount ?? 0, Math.min(nextOffset, runEvents.length));
        const isDone = resolvedNextOffset === null && maxCovered >= runEvents.length;
        readProgress.set(args.runId, {
          nextOffset: isDone ? null : (resolvedNextOffset ?? prev?.nextOffset ?? null),
          readCount: maxCovered,
          status: isDone ? "done" : "in_progress",
          total: runEvents.length,
        });
        return result({
          events: page,
          nextOffset: resolvedNextOffset,
          offset,
          runId: args.runId,
          total: runEvents.length,
        });
      },
    },
    {
      name: "read_event",
      label: "Read event",
      description: "Read one event referenced by a run, candidate memory source, or finding.",
      executionMode: "sequential",
      parameters: ReadEventSchema,
      execute: async (_id, value) => {
        track("read_event", value, "read");
        const args = validateToolInput(ReadEventSchema, value);
        const source = allowed.get(args.eventId);
        if (!source || source.runId !== args.runId) throw new Error("Source not allowed");
        if (sessions.find(source.sessionId)?.workspaceId !== workspaceId)
          throw new Error("Source not in workspace");
        const runEvents = runs.get(args.runId);
        const cachedEvent = runEvents?.find(
          (item) => item.id === source.eventId && item.seq === source.eventSeq,
        );
        const event =
          cachedEvent ??
          (await events.load(source.sessionId, signal)).events.find(
            (item) =>
              item.id === source.eventId &&
              item.seq === source.eventSeq &&
              item.runId === source.runId,
          );
        if (!event) throw new Error("Source event not found");
        readRuns.add(args.runId);
        readEvents.add(source.eventId);
        return result(projectEvent(event, projectEventData));
      },
    },
    {
      name: SEARCH_MEMORIES_TOOL_NAME,
      label: "Search memories",
      description: "Search workspace memories by text.",
      executionMode: "sequential",
      parameters: SearchSchema,
      execute: async (_id, value) => {
        track(SEARCH_MEMORIES_TOOL_NAME, value, "read");
        const args = validateToolInput(SearchSchema, value);
        return result(
          (
            await memories.searchForDreaming(args.query, workspaceId, args.limit ?? 20, signal)
          ).filter((memory) => memory.workspaceId === workspaceId),
        );
      },
    },
    {
      name: "list_memories",
      label: "List memories",
      description: "Page through workspace memories without a query.",
      executionMode: "sequential",
      parameters: ListMemoriesSchema,
      execute: async (_id, value) => {
        track("list_memories", value, "read");
        const args = validateToolInput(ListMemoriesSchema, value);
        const all = memoryStore.list().filter((memory) => memory.workspaceId === workspaceId);
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const draftedMemories =
          offset === 0 && changes && changes.length > 0
            ? changes.map((change) => {
                const current =
                  change.expectedRevision === null ? null : memoryStore.find(change.memoryId);
                const prior = current ? dreaming.findRevision(current.id, current.revision) : null;
                const priorSources = current
                  ? dreaming.listSources(current.id, current.revision)
                  : [];
                return {
                  applicability: change.applicability,
                  content: change.content,
                  evidenceStatus: change.evidenceStatus,
                  memoryId: change.memoryId,
                  revision: resolveDreamingRevision(change, current, prior, priorSources),
                };
              })
            : undefined;
        return result({
          ...(draftedMemories === undefined ? {} : { draftedMemories }),
          memories: all.slice(offset, offset + limit),
          nextOffset: offset + limit < all.length ? offset + limit : null,
          total: all.length,
        });
      },
    },
    {
      name: "read_memory",
      label: "Read memory",
      description: "Read a workspace memory, its versions, and source references.",
      executionMode: "sequential",
      parameters: ReadMemorySchema,
      execute: async (_id, value) => {
        track("read_memory", value, "read");
        const args = validateToolInput(ReadMemorySchema, value);
        const memory = memoryStore.find(args.memoryId);
        if (!memory || memory.workspaceId !== workspaceId) throw new Error("Memory not found");
        const revisionNumber = args.revision ?? memory.revision;
        const revision = dreaming.findRevision(memory.id, revisionNumber);
        if (!revision && memory.revision !== revisionNumber) throw new Error("Revision not found");
        const memorySources = dreaming.listSources(memory.id, revisionNumber);
        for (const source of memorySources) allowed.set(source.eventId, source);
        return result({ memory, revision, sources: memorySources });
      },
    },
    {
      name: "read_wiki",
      label: "Read Wiki",
      description: "Read a Wiki file (index or topic), or list files if name is omitted.",
      executionMode: "sequential",
      parameters: ReadWikiSchema,
      execute: async (_id, value) => {
        track("read_wiki", value, "read");
        const args = validateToolInput(ReadWikiSchema, value);
        if (args.name === "context.md") throw new Error("Context is not part of the Wiki");
        return result(args.name === undefined ? [...files.keys()] : (files.get(args.name) ?? null));
      },
    },
    {
      name: "read_context",
      label: "Read context",
      description: "Read the current formal injected context.",
      executionMode: "sequential",
      parameters: ReadContextSchema,
      execute: async (_id, value) => {
        track("read_context", value, "read");
        validateToolInput(ReadContextSchema, value);
        return result({ content: context.content });
      },
    },
  ];
}

// 为单个 Session 只读审计子 Agent 构造工具集：四层记忆全量只读 + 结构化发现账本 + 临时外置笔记，严禁任何正式写入。
export function createDreamingSessionTools(options: {
  context: { content: string };
  dreaming: {
    findRevision(memoryId: string, revision: number): MemoryRevision | null;
    listSources(memoryId: string, revision: number): MemoryRevisionSource[];
  };
  events: {
    load(sessionId: string, signal?: AbortSignal): Promise<{ events: readonly DreamingEvent[] }>;
  };
  files: ReadonlyMap<string, string>;
  findings: DreamingSessionFinding[];
  globalCandidates: DreamingSessionGlobalCandidate[];
  input: { sessionId: string; workspaceId: string };
  memories: MemoryService;
  memoryStore: Pick<MemoryRepository, "find" | "list">;
  onLimit: (reason: string) => void;
  onToolCall?: (info: { calls: number; toolName: string }) => void;
  projectEventData: (data: unknown) => unknown;
  projectRunEventData?: (data: unknown) => unknown;
  provisionalMemories: readonly ProvisionalMemory[];
  readEvents: Set<string>;
  readProgress: Map<string, DreamingRunReadProgress>;
  readRuns: Set<string>;
  runs: ReadonlyMap<string, readonly DreamingEvent[]>;
  scratchpad: DreamingScratchpadStore;
  sessions: { find(sessionId: string): { workspaceId: string } | null };
  signal: AbortSignal;
}): readonly AgentTool[] {
  const {
    context,
    dreaming,
    events,
    files,
    findings,
    globalCandidates,
    input,
    memories,
    memoryStore,
    onLimit,
    onToolCall,
    projectEventData,
    projectRunEventData,
    provisionalMemories,
    readEvents,
    readProgress,
    readRuns,
    runs,
    scratchpad,
    sessions,
    signal,
  } = options;

  const allowed = new Map<string, DreamingEventSourceRef>();
  const provisionalIds = new Set(provisionalMemories.map((item) => item.id));
  const { track } = createCallGuard({
    onLimit,
    ...(onToolCall === undefined ? {} : { onToolCall }),
    signal,
  });

  const validateEventIds = (eventIds: readonly string[], allowEmpty: boolean): string[] => {
    if (!allowEmpty && eventIds.length === 0) throw new Error("At least one eventId is required");
    const unique = [...new Set(eventIds)];
    for (const eventId of unique) {
      const source = allowed.get(eventId);
      if (!source) throw new Error("Event not allowed");
      if (sessions.find(source.sessionId)?.workspaceId !== input.workspaceId)
        throw new Error("Event not in workspace");
      if (!readEvents.has(eventId)) throw new Error("Event must be read before recording finding");
    }
    return unique;
  };

  const validateReferences = (targetMemoryId: string | null, provisionalId: string | null) => {
    if (targetMemoryId !== null) {
      const memory = memoryStore.find(targetMemoryId);
      if (!memory || memory.workspaceId !== input.workspaceId)
        throw new Error("Target memory not found");
    }
    if (provisionalId !== null && !provisionalIds.has(provisionalId))
      throw new Error("Provisional memory not found in this session");
  };

  const readTools = createReadOnlyDreamingTools({
    allowed,
    context,
    dreaming,
    events,
    files,
    memories,
    memoryStore,
    projectEventData,
    ...(projectRunEventData === undefined ? {} : { projectRunEventData }),
    provisionalMemories,
    readEvents,
    readProgress,
    readRuns,
    runs,
    sessions,
    signal,
    track,
    workspaceId: input.workspaceId,
  });

  return [
    ...readTools,
    {
      name: "record_finding",
      label: "Record finding",
      description:
        "Record a structured finding (confirm, correct, add, conflict, obsolete, or provisional_verdict) into this session's externalized findings ledger.",
      executionMode: "sequential",
      parameters: RecordFindingSchema,
      execute: async (_id, value) => {
        track("record_finding", value, "write");
        const args = validateToolInput(RecordFindingSchema, value);
        if (findings.length >= MAX_FINDINGS_PER_SESSION)
          throw new Error("Too many session findings");
        validateReferences(args.targetMemoryId, args.provisionalId);
        const allowEmptyEvents = args.kind === DreamingFindingKind.PROVISIONAL_VERDICT;
        const verifiedEventIds = validateEventIds(args.eventIds, allowEmptyEvents);
        const finding: DreamingSessionFinding = {
          applicability: args.applicability,
          eventIds: verifiedEventIds,
          evidenceStatus: args.evidenceStatus,
          id: randomUUID(),
          kind: args.kind,
          provisionalId: args.provisionalId,
          suggestion: args.suggestion,
          summary: args.summary,
          targetMemoryId: args.targetMemoryId,
        };
        findings.push(finding);
        return result({ findingId: finding.id, totalFindings: findings.length });
      },
    },
    {
      name: "update_finding",
      label: "Update finding",
      description:
        "Update an existing finding in this session's ledger when later runs refine, confirm, or supersede earlier conclusions.",
      executionMode: "sequential",
      parameters: UpdateFindingSchema,
      execute: async (_id, value) => {
        track("update_finding", value, "write");
        const args = validateToolInput(UpdateFindingSchema, value);
        const existing = findings.find((item) => item.id === args.findingId);
        if (!existing) throw new Error("Finding not found");
        const nextKind = args.kind ?? existing.kind;
        const nextTargetMemoryId =
          args.targetMemoryId === undefined ? existing.targetMemoryId : args.targetMemoryId;
        const nextProvisionalId =
          args.provisionalId === undefined ? existing.provisionalId : args.provisionalId;
        validateReferences(nextTargetMemoryId, nextProvisionalId);
        const nextEventIds =
          args.eventIds === undefined
            ? existing.eventIds
            : validateEventIds(args.eventIds, nextKind === DreamingFindingKind.PROVISIONAL_VERDICT);
        existing.kind = nextKind;
        existing.targetMemoryId = nextTargetMemoryId;
        existing.provisionalId = nextProvisionalId;
        if (args.summary !== undefined) existing.summary = args.summary;
        if (args.applicability !== undefined) existing.applicability = args.applicability;
        if (args.evidenceStatus !== undefined) existing.evidenceStatus = args.evidenceStatus;
        existing.eventIds = nextEventIds;
        if (args.suggestion !== undefined) existing.suggestion = args.suggestion;
        return result({ findingId: existing.id, updated: true });
      },
    },
    {
      name: "remove_finding",
      label: "Remove finding",
      description: "Remove an invalidated or superseded finding from this session's ledger.",
      executionMode: "sequential",
      parameters: RemoveFindingSchema,
      execute: async (_id, value) => {
        track("remove_finding", value, "write");
        const args = validateToolInput(RemoveFindingSchema, value);
        const index = findings.findIndex((item) => item.id === args.findingId);
        if (index < 0) throw new Error("Finding not found");
        findings.splice(index, 1);
        return result({ removed: true, totalFindings: findings.length });
      },
    },
    {
      name: "list_findings",
      label: "List findings",
      description: "List all structured findings currently recorded in this session's ledger.",
      executionMode: "sequential",
      parameters: ListFindingsSchema,
      execute: async (_id, value) => {
        track("list_findings", value, "read");
        validateToolInput(ListFindingsSchema, value);
        return result(findings);
      },
    },
    {
      name: "record_global_candidate",
      label: "Record global candidate",
      description:
        "Record a durable cross-project experience candidate supported by read eventIds for the Workspace Coordinator to review.",
      executionMode: "sequential",
      parameters: GlobalCandidateSchema,
      execute: async (_id, value) => {
        track("record_global_candidate", value, "write");
        const args = validateToolInput(GlobalCandidateSchema, value);
        if (globalCandidates.length >= MAX_GLOBAL_CANDIDATES)
          throw new Error("Too many global candidates");
        const candidate: DreamingSessionGlobalCandidate = {
          applicability: args.applicability,
          content: args.content,
          eventIds: validateEventIds(args.eventIds, false),
          evidence: args.evidence,
          id: randomUUID(),
        };
        globalCandidates.push(candidate);
        return result({ candidateId: candidate.id, totalCandidates: globalCandidates.length });
      },
    },
    {
      name: "remove_global_candidate",
      label: "Remove global candidate",
      description: "Remove a previously recorded global candidate from this session's ledger.",
      executionMode: "sequential",
      parameters: RemoveGlobalCandidateSchema,
      execute: async (_id, value) => {
        track("remove_global_candidate", value, "write");
        const args = validateToolInput(RemoveGlobalCandidateSchema, value);
        const index = globalCandidates.findIndex((item) => item.id === args.candidateId);
        if (index < 0) throw new Error("Global candidate not found");
        globalCandidates.splice(index, 1);
        return result({ removed: true, totalCandidates: globalCandidates.length });
      },
    },
    {
      name: "list_global_candidates",
      label: "List global candidates",
      description: "List all cross-project candidates currently recorded in this session's ledger.",
      executionMode: "sequential",
      parameters: ListGlobalCandidatesSchema,
      execute: async (_id, value) => {
        track("list_global_candidates", value, "read");
        validateToolInput(ListGlobalCandidatesSchema, value);
        return result(globalCandidates);
      },
    },
    {
      name: "write_scratchpad",
      label: "Write temporary note",
      description:
        "Write an ephemeral Markdown note (e.g. timeline.md or open-questions.md) to externalize working memory across context compactions. Deleted automatically before reporting.",
      executionMode: "sequential",
      parameters: WriteScratchpadSchema,
      execute: async (_id, value) => {
        track("write_scratchpad", value, "write");
        const args = validateToolInput(WriteScratchpadSchema, value);
        if (!DREAMING_SCRATCHPAD_NAME_PATTERN.test(args.name))
          throw new Error("Invalid scratchpad filename");
        const existing = await scratchpad.list();
        if (!existing.includes(args.name) && existing.length >= MAX_SCRATCHPAD_FILES)
          throw new Error("Too many scratchpad notes");
        await scratchpad.write(args.name, args.content);
        return result({ characters: args.content.length, name: args.name });
      },
    },
    {
      name: "read_scratchpad",
      label: "Read temporary note",
      description: "Read one ephemeral Markdown note written earlier in this session review.",
      executionMode: "sequential",
      parameters: ReadScratchpadSchema,
      execute: async (_id, value) => {
        track("read_scratchpad", value, "read");
        const args = validateToolInput(ReadScratchpadSchema, value);
        if (!DREAMING_SCRATCHPAD_NAME_PATTERN.test(args.name))
          throw new Error("Invalid scratchpad filename");
        return result({ content: await scratchpad.read(args.name), name: args.name });
      },
    },
    {
      name: "list_scratchpad",
      label: "List temporary notes",
      description: "List all ephemeral Markdown note names currently stored for this session review.",
      executionMode: "sequential",
      parameters: ListScratchpadSchema,
      execute: async (_id, value) => {
        track("list_scratchpad", value, "read");
        validateToolInput(ListScratchpadSchema, value);
        return result(await scratchpad.list());
      },
    },
    {
      name: "remove_scratchpad",
      label: "Remove temporary note",
      description: "Delete one ephemeral Markdown note when no longer needed.",
      executionMode: "sequential",
      parameters: RemoveScratchpadSchema,
      execute: async (_id, value) => {
        track("remove_scratchpad", value, "write");
        const args = validateToolInput(RemoveScratchpadSchema, value);
        if (!DREAMING_SCRATCHPAD_NAME_PATTERN.test(args.name))
          throw new Error("Invalid scratchpad filename");
        return result({ name: args.name, removed: await scratchpad.remove(args.name) });
      },
    },
  ];
}

// 为工作区 Dreaming 主 Agent 构造工具集：协调 Session 子 Agent + 裁决只读工具 + 唯一正式写入权。
export function createDreamingTools(options: {
  input: { workspaceId: string };
  signal: AbortSignal;
  runs: ReadonlyMap<string, readonly DreamingEvent[]>;
  provisionalMemories?: readonly ProvisionalMemory[];
  readRuns: Set<string>;
  readEvents?: Set<string>;
  readProgress?: Map<string, DreamingRunReadProgress>;
  files: Map<string, string>;
  context: { content: string };
  changes: DreamingMemoryChange[];
  globalCandidates: GlobalDreamingCandidate[];
  sessions: { find(sessionId: string): { workspaceId: string } | null };
  events: {
    load(sessionId: string, signal?: AbortSignal): Promise<{ events: readonly DreamingEvent[] }>;
  };
  memories: MemoryService;
  memoryStore: Pick<MemoryRepository, "find" | "list">;
  dreaming: {
    findRevision(memoryId: string, revision: number): MemoryRevision | null;
    listSources(memoryId: string, revision: number): MemoryRevisionSource[];
  };
  projectEventData: (data: unknown) => unknown;
  projectRunEventData?: (data: unknown) => unknown;
  onLimit: (reason: string) => void;
  onToolCall?: (info: { calls: number; toolName: string }) => void;
  reviewSession?: (input: {
    focus?: string;
    sessionId: string;
  }) => Promise<DreamingSessionReviewReport>;
}): readonly AgentTool[] {
  const {
    input,
    signal,
    runs,
    provisionalMemories = [],
    readRuns,
    readEvents = new Set<string>(),
    readProgress = new Map<string, DreamingRunReadProgress>(),
    files,
    context,
    changes,
    globalCandidates,
    sessions,
    events,
    memories,
    memoryStore,
    dreaming,
    projectEventData,
    projectRunEventData,
    onLimit,
    onToolCall,
    reviewSession,
  } = options;

  const allowed = new Map<string, DreamingEventSourceRef>();
  const { track } = createCallGuard({
    onLimit,
    ...(onToolCall === undefined ? {} : { onToolCall }),
    signal,
  });

  const sources = (eventIds: readonly string[]) =>
    eventIds.map((eventId) => {
      const source = allowed.get(eventId);
      if (!source) throw new Error("Event not allowed");
      if (sessions.find(source.sessionId)?.workspaceId !== input.workspaceId)
        throw new Error("Event not in workspace");
      if (!readEvents.has(eventId)) throw new Error("Event must be read before drafting");
      return source;
    });

  const readTools = createReadOnlyDreamingTools({
    allowed,
    changes,
    context,
    dreaming,
    events,
    files,
    memories,
    memoryStore,
    projectEventData,
    ...(projectRunEventData === undefined ? {} : { projectRunEventData }),
    provisionalMemories,
    readEvents,
    readProgress,
    readRuns,
    runs,
    sessions,
    signal,
    track,
    workspaceId: input.workspaceId,
  });

  const sessionRunIds = new Map<string, string[]>();
  for (const [runId, runEvents] of runs) {
    const sessionId = runEvents[0]?.sessionId;
    if (!sessionId) continue;
    const list = sessionRunIds.get(sessionId) ?? [];
    list.push(runId);
    sessionRunIds.set(sessionId, list);
  }

  const tools: AgentTool[] = [
    ...(reviewSession
      ? [
          {
            name: "review_session",
            label: "Review session via sub-agent",
            description:
              "Dispatch a dedicated read-only Session Reviewer sub-agent to audit all unread pending runs of one session in chronological order against the current memory hierarchy. Returns structured findings, global candidates, and remaining unreviewed runs.",
            executionMode: "parallel" as const,
            parameters: ReviewSessionSchema,
            execute: async (_id: string, value: unknown) => {
              track("review_session", value, "review");
              const args = validateToolInput(ReviewSessionSchema, value);
              if (!sessionRunIds.has(args.sessionId))
                throw new Error("Session has no eligible runs in this batch");
              const report = await reviewSession({
                sessionId: args.sessionId,
                ...(args.focus === undefined ? {} : { focus: args.focus }),
              });
              const remainingUnreviewedRunIds = [...runs.keys()].filter(
                (runId) => !readRuns.has(runId),
              );
              const remainingSessionIds = [...sessionRunIds.entries()]
                .filter(([, ids]) => ids.some((runId) => !readRuns.has(runId)))
                .map(([sessionId]) => sessionId);
              return result({
                ...report,
                remainingSessionIds,
                remainingUnreviewedRunIds,
              });
            },
          } satisfies AgentTool,
        ]
      : []),
    ...readTools,
    {
      name: "write_context",
      label: "Write context draft",
      description:
        "Replace the injected context.md draft (<= 2000 chars). Order strictly: long-term workspace memory summaries FIRST, then a bottom navigation section linking ONLY to index.md. Do NOT include [memory:ID@REVISION] citations, topic file links, or provisional entries.",
      executionMode: "sequential",
      parameters: WriteContextSchema,
      execute: async (_id, value) => {
        track("write_context", value, "write");
        const args = validateToolInput(WriteContextSchema, value);
        if (/\[memory:[^\]]*\]/i.test(args.content))
          throw new Error(
            "context.md must not contain [memory:ID@REVISION] citations; put citations only in Wiki topic files",
          );
        const prose = args.content
          .replaceAll(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm, "")
          .replaceAll(/`+[^`\n]*`+/g, "");
        let hasIndexLink = false;
        for (const link of prose.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)) {
          const target = link[1]?.split("#", 1)[0];
          if (!target || !/\.md$/i.test(target) || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
            continue;
          const targetName = target.startsWith("./") ? target.slice(2) : target;
          if (targetName === "index.md") hasIndexLink = true;
          else
            throw new Error(
              "context.md navigation must link ONLY to index.md (do not link directly to topic files)",
            );
        }
        if (!hasIndexLink)
          throw new Error("context.md must include a navigation link to index.md at the end");
        const lines = args.content.split(/\r?\n/);
        const lastIndexLine = lines.findLastIndex((line) =>
          /\(\.?\/?index\.md(?:#[^)]*)?\)/i.test(line),
        );
        if (
          lastIndexLine < 0 ||
          lines
            .slice(lastIndexLine + 1)
            .join("\n")
            .trim().length > 0
        ) {
          throw new Error(
            "context.md must place long-term memory content FIRST and the index.md navigation link at the very end",
          );
        }
        context.content = args.content;
        return result({ characters: args.content.length });
      },
    },
    {
      name: "draft_memory",
      label: "Draft memory",
      description:
        "Create or update a workspace memory using supporting verified event ids. When a finding concerns an existing memory, pass its memoryId so the old revision is preserved. Calling again with the same memoryId replaces the draft; duplicate content automatically reuses the existing workspace memoryId.",
      executionMode: "sequential",
      parameters: DraftSchema,
      execute: async (_id, value) => {
        track("draft_memory", value, "write");
        const args = validateToolInput(DraftSchema, value);
        const normalized = normalizeMemoryText(args.content);
        if (!normalized) throw new Error("Memory content must not be empty");
        const workspaceMemories = memoryStore
          .list()
          .filter((item) => item.workspaceId === input.workspaceId);
        let memory = args.memoryId === null ? null : memoryStore.find(args.memoryId);
        if (args.memoryId !== null && (!memory || memory.workspaceId !== input.workspaceId))
          throw new Error("Memory not found");
        let deduplicated = false;
        if (memory === null) {
          const existingMemory = workspaceMemories.find(
            (item) => normalizeMemoryText(item.content) === normalized,
          );
          if (existingMemory) {
            memory = existingMemory;
            deduplicated = true;
          }
        } else {
          const duplicateOther = workspaceMemories.find(
            (item) => item.id !== memory?.id && normalizeMemoryText(item.content) === normalized,
          );
          if (duplicateOther)
            throw new Error(
              `Memory content duplicates existing workspace memory ${duplicateOther.id}; update that memory instead`,
            );
        }
        const existingDraftByContent =
          memory === null
            ? changes.find((item) => normalizeMemoryText(item.content) === normalized)
            : undefined;
        if (existingDraftByContent) deduplicated = true;
        const memoryId = memory?.id ?? existingDraftByContent?.memoryId ?? randomUUID();
        const incomingSources = sources(args.eventIds);
        const existingIndex = changes.findIndex((item) => item.memoryId === memoryId);
        const priorDraft = existingIndex >= 0 ? changes[existingIndex] : undefined;
        const mergedSources = priorDraft
          ? [
              ...priorDraft.sources,
              ...incomingSources.filter(
                (src) =>
                  !priorDraft.sources.some(
                    (existingSrc) =>
                      existingSrc.sessionId === src.sessionId &&
                      existingSrc.runId === src.runId &&
                      existingSrc.eventId === src.eventId,
                  ),
              ),
            ]
          : incomingSources;
        const change: DreamingMemoryChange = {
          memoryId,
          expectedRevision: memory?.revision ?? null,
          content: args.content,
          applicability: args.applicability,
          evidenceStatus: args.evidenceStatus,
          sources: deduplicated ? mergedSources : incomingSources,
        };
        if (existingIndex >= 0) changes[existingIndex] = change;
        else changes.push(change);
        const prior = memory ? dreaming.findRevision(memory.id, memory.revision) : null;
        const priorSources = memory ? dreaming.listSources(memory.id, memory.revision) : [];
        return result({
          ...(deduplicated ? { deduplicated: true } : {}),
          memoryId,
          revision: resolveDreamingRevision(change, memory, prior, priorSources),
        });
      },
    },
    {
      name: "list_drafts",
      label: "List memory drafts",
      description:
        "List all workspace memories drafted in this batch along with their exact memoryId and revision for citing in Wiki topic files.",
      executionMode: "sequential",
      parameters: ListDraftsSchema,
      execute: async (_id, value) => {
        track("list_drafts", value, "read");
        validateToolInput(ListDraftsSchema, value);
        return result(
          changes.map((change) => {
            const current =
              change.expectedRevision === null ? null : memoryStore.find(change.memoryId);
            const prior = current ? dreaming.findRevision(current.id, current.revision) : null;
            const priorSources = current ? dreaming.listSources(current.id, current.revision) : [];
            return {
              applicability: change.applicability,
              content: change.content,
              evidenceStatus: change.evidenceStatus,
              expectedRevision: change.expectedRevision,
              memoryId: change.memoryId,
              revision: resolveDreamingRevision(change, current, prior, priorSources),
              sourceCount: change.sources.length,
            };
          }),
        );
      },
    },
    {
      name: "propose_global_memory",
      label: "Propose global memory",
      description:
        "Propose a durable cross-project memory supported by verified event ids; omit if none qualifies.",
      executionMode: "sequential",
      parameters: GlobalCandidateSchema,
      execute: async (_id, value) => {
        track("propose_global_memory", value, "write");
        const args = validateToolInput(GlobalCandidateSchema, value);
        if (globalCandidates.length >= MAX_GLOBAL_CANDIDATES)
          throw new Error("Too many global candidates");
        globalCandidates.push({
          content: args.content,
          applicability: args.applicability,
          evidence: args.evidence,
          sources: sources(args.eventIds),
        });
        return result({ accepted: true });
      },
    },
    {
      name: "write_wiki",
      label: "Write Wiki draft",
      description:
        "Write one Wiki Markdown file: index.md (pure directory of topic files ONLY—headings and topic links only, no prose overview, no memory list, no [memory:...] citations) or a topic filename (must cite valid [memory:ID@REVISION]).",
      executionMode: "sequential",
      parameters: WriteWikiSchema,
      execute: async (_id, value) => {
        track("write_wiki", value, "write");
        const args = validateToolInput(WriteWikiSchema, value);
        if (!DREAMING_WIKI_NAME_PATTERN.test(args.name) || args.name === "context.md")
          throw new Error("Invalid Wiki filename");
        const prose = stripCodeForLinkCheck(args.content);
        const uncreatedLinkedFiles: string[] = [];
        for (const link of prose.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)) {
          const target = link[1]?.split("#", 1)[0];
          if (!target || !/\.md$/i.test(target) || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
            continue;
          const targetName = target.startsWith("./") ? target.slice(2) : target;
          if (!DREAMING_WIKI_NAME_PATTERN.test(targetName) || targetName === "context.md")
            throw new Error(
              `Invalid Wiki link "${target}"; only single-level Wiki filenames (not workspace source paths) may be linked`,
            );
          if (targetName !== args.name && !files.has(targetName))
            uncreatedLinkedFiles.push(targetName);
        }
        if (args.name === "index.md") {
          if (args.content.length > 4000) throw new Error("index.md exceeds 4000 character budget");
          if (/\[memory:[^\]]*\]/i.test(args.content))
            throw new Error(
              "index.md is a directory of topic files only and must not contain [memory:ID@REVISION] citations",
            );
          if (!isDirectoryOnlyIndex(args.content))
            throw new Error(
              "index.md must contain only headings and topic file links (no prose paragraphs or memory lists)",
            );
        } else {
          for (const raw of args.content.matchAll(/\[memory:[^\]]*\]/gi)) {
            if (!/^\[memory:[0-9a-f-]{36}@\d+\]$/i.test(raw[0]))
              throw new Error(
                `Invalid memory citation "${raw[0]}"; expected exact format [memory:UUID@REVISION]`,
              );
          }
          const citations = [...args.content.matchAll(/\[memory:([0-9a-f-]{36})@(\d+)\]/gi)];
          if (citations.length === 0)
            throw new Error(
              "Topic Wiki files must cite at least one formal workspace memory using [memory:UUID@REVISION]",
            );
          for (const match of citations) {
            const memoryId = match[1];
            const revision = Number(match[2]);
            if (!memoryId || !Number.isSafeInteger(revision) || revision < 1)
              throw new Error(`Invalid memory citation "${match[0]}"`);
            const change = changes.find((item) => item.memoryId === memoryId);
            if (change) {
              const current = change.expectedRevision === null ? null : memoryStore.find(memoryId);
              const prior = current ? dreaming.findRevision(memoryId, current.revision) : null;
              const priorSources = current ? dreaming.listSources(memoryId, current.revision) : [];
              const next = resolveDreamingRevision(change, current, prior, priorSources);
              if (revision === next) continue;
            }
            const existing = memoryStore.find(memoryId);
            if (!existing || existing.workspaceId !== input.workspaceId)
              throw new Error(
                `Wiki cites unknown workspace memory ${memoryId}; call draft_memory first or check existing memoryId`,
              );
            if (existing.revision !== revision && !dreaming.findRevision(memoryId, revision))
              throw new Error(
                `Wiki cites unknown revision ${memoryId}@${revision} (current revision is ${existing.revision})`,
              );
          }
          let projectedTopicsLength = args.content.length;
          for (const [existingName, existingText] of files) {
            if (existingName !== "index.md" && existingName !== args.name)
              projectedTopicsLength += existingText.length;
          }
          if (projectedTopicsLength > 40000)
            throw new Error(
              `Total Wiki topic files length (${projectedTopicsLength}) exceeds 40000 character budget`,
            );
        }
        files.set(args.name, args.content);
        return result({
          name: args.name,
          ...(uncreatedLinkedFiles.length > 0
            ? {
                warning: `Referenced Wiki files do not exist yet: ${uncreatedLinkedFiles.join(", ")}. Create them or remove the links before finishing.`,
              }
            : {}),
        });
      },
    },
    {
      name: "delete_wiki",
      label: "Delete Wiki topic draft",
      description:
        "Delete an obsolete topic Wiki file from this workspace draft. Cannot delete index.md or context.md.",
      executionMode: "sequential",
      parameters: DeleteWikiSchema,
      execute: async (_id, value) => {
        track("delete_wiki", value, "write");
        const args = validateToolInput(DeleteWikiSchema, value);
        if (
          !DREAMING_WIKI_NAME_PATTERN.test(args.name) ||
          args.name === "index.md" ||
          args.name === "context.md"
        )
          throw new Error("Only topic Wiki files can be deleted");
        return result({ deleted: files.delete(args.name), name: args.name });
      },
    },
    {
      name: "validate_drafts",
      label: "Validate Wiki and context drafts",
      description:
        "Run all publish-time validation checks across context.md, index.md, all topic files, links, budgets, and memory citations. Call before finishing whenever you edited Wiki or context.",
      executionMode: "sequential",
      parameters: ValidateDraftsSchema,
      execute: async (_id, value) => {
        track("validate_drafts", value, "read");
        validateToolInput(ValidateDraftsSchema, value);
        const issues: string[] = [];
        const ctx = context.content;
        if (ctx.length > 2000) issues.push(`context.md length (${ctx.length}) exceeds 2000`);
        if (/\[memory:[^\]]*\]/i.test(ctx))
          issues.push("context.md must not include [memory:...] references");
        const ctxProse = stripCodeForLinkCheck(ctx);
        let ctxHasIndex = false;
        for (const link of ctxProse.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)) {
          const target = link[1]?.split("#", 1)[0];
          if (!target || !/\.md$/i.test(target) || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
            continue;
          const targetName = target.startsWith("./") ? target.slice(2) : target;
          if (targetName === "index.md") ctxHasIndex = true;
          else issues.push(`context.md must link only to index.md, found "${target}"`);
        }
        if (!ctxHasIndex) issues.push("context.md must link to index.md at the end");
        const ctxLines = ctx.split(/\r?\n/);
        const lastIndexLine = ctxLines.findLastIndex((line) =>
          /\(\.?\/?index\.md(?:#[^)]*)?\)/i.test(line),
        );
        if (
          lastIndexLine >= 0 &&
          ctxLines
            .slice(lastIndexLine + 1)
            .join("\n")
            .trim().length > 0
        ) {
          issues.push("context.md must place index.md navigation at the very end after memories");
        }
        const index = files.get("index.md");
        if (index === undefined) issues.push("index.md is missing");
        else {
          if (index.length > 4000) issues.push(`index.md length (${index.length}) exceeds 4000`);
          if (/\[memory:[^\]]*\]/i.test(index))
            issues.push("index.md must not contain [memory:...] references");
          if (!isDirectoryOnlyIndex(index))
            issues.push("index.md must contain only headings and topic links");
        }
        let topicsLength = 0;
        for (const [name, text] of files) {
          const prose = stripCodeForLinkCheck(text);
          for (const link of prose.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)) {
            const target = link[1]?.split("#", 1)[0];
            if (!target || !/\.md$/i.test(target) || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
              continue;
            const targetName = target.startsWith("./") ? target.slice(2) : target;
            if (!DREAMING_WIKI_NAME_PATTERN.test(targetName) || !files.has(targetName))
              issues.push(`${name} links to missing Wiki document "${target}"`);
          }
          if (name !== "index.md") {
            topicsLength += text.length;
            if (index !== undefined && !index.includes(name))
              issues.push(`Topic "${name}" is not listed in index.md`);
            if (!/\[memory:[0-9a-f-]{36}@\d+\]/i.test(text))
              issues.push(`Topic "${name}" must cite at least one [memory:UUID@REVISION]`);
          }
        }
        if (topicsLength > 40000)
          issues.push(`Total topic files length (${topicsLength}) exceeds 40000`);
        const remainingRuns = [...runs.keys()].filter((runId) => !readRuns.has(runId));
        if (remainingRuns.length > 0)
          issues.push(`Unreviewed runs remaining: ${remainingRuns.join(", ")}`);
        return result({ issues, valid: issues.length === 0 });
      },
    },
  ];

  return tools;
}
