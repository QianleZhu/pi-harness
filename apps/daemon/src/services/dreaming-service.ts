import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAgent, type HarnessEvent } from "@pi-harness/agent-runtime";
import {
  createDreamingSessionTools,
  createDreamingTools,
  DREAMING_AGENT_PROMPT,
  DREAMING_BOOTSTRAP_PROMPT,
  DREAMING_SESSION_AGENT_PROMPT,
  DREAMING_SESSION_BOOTSTRAP_PROMPT,
  type DreamingMemoryChange,
  type DreamingRunReadProgress,
  DreamingRunStatus,
  type DreamingSessionFinding,
  type DreamingSessionGlobalCandidate,
  type DreamingSessionReviewReport,
  type GlobalDreamingCandidate,
  type MemoryService,
  type ProvisionalMemory,
  resolveDreamingRevision,
} from "@pi-harness/memory";
import type { SessionRepository } from "../storage/database.js";
import type {
  DreamingRunRecord,
  SqliteDreamingRepository,
} from "../storage/dreaming-repository.js";
import type { SqliteMemoryRepository } from "../storage/memory-repository.js";
import type { SessionEventStore } from "../storage/session-event-store.js";
import {
  buildCoordinatorProgressContract,
  buildSessionProgressContract,
  createDreamingContextTransformer,
} from "../utils/dreaming-compaction.js";
import {
  DreamingTaskError,
  isTransientDreamingModelError,
  toDreamingFailureDetails,
} from "../utils/dreaming-diagnostics.js";
import {
  compactRunEventData,
  DREAMING_LOAD_EVENT_TYPES,
  selectRunEvents,
  textData,
} from "../utils/dreaming-events.js";
import { FileDreamingScratchpadStore } from "../utils/dreaming-scratchpad.js";
import {
  contextDirectory,
  createDreamingDirectoryId,
  DEFAULT_MEMORY_CONTEXT,
  DREAMING_DIRECTORY_ID_PATTERN,
  EMPTY_WIKI_INDEX,
  ID_PATTERN,
  readContextFile,
  readWiki,
  stripRecordedMemorySection,
  validateContext,
  validateWiki,
} from "../utils/dreaming-wiki.js";
import type { GlobalDreamingService } from "./global-dreaming-service.js";
import type { ProviderService, ResolvedRunModel } from "./provider-service.js";

const DREAMING_TIMEOUT_MS = 20 * 60_000;
const SESSION_REVIEW_TIMEOUT_MS = 12 * 60_000;
const MAX_CONCURRENT_SESSION_AGENTS = 2;
const MAX_TRANSIENT_ATTEMPTS = 2;

function extractAssistantSummary(messages: readonly { content?: unknown; role?: string }[]): string {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !Array.isArray(last.content)) return "";
  return last.content
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
        ? [part.text.trim()]
        : [],
    )
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
}

// 限制单工作区内并发执行的 Session 子 Agent 数量，避免打满自定义 Provider 接口。
function createConcurrencyGate(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async <T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    if (active >= limit) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = waiters.indexOf(onRelease);
          if (index >= 0) waiters.splice(index, 1);
          reject(signal.reason ?? new Error("Dreaming aborted"));
        };
        const onRelease = () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiters.push(onRelease);
      });
    }
    signal.throwIfAborted();
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiters.shift()?.();
    }
  };
}

// 一个工作区运行一个 Dreaming 主协调 Agent，按 Session 派发只读子 Agent 审计未读 Run 并由主 Agent 单写者原子发布。
export class DreamingService {
  public constructor(
    private readonly root: string,
    private readonly sessions: SessionRepository,
    private readonly events: SessionEventStore,
    private readonly providers: ProviderService,
    private readonly memories: MemoryService,
    private readonly memoryStore: SqliteMemoryRepository,
    private readonly dreaming: SqliteDreamingRepository,
    private readonly globalService: GlobalDreamingService,
  ) {}

  // 同一工作区的全部待处理 Run 按 Session 交由只读子 Agent 审计，再由主 Agent 整合裁决并原子发布。
  public async processRuns(input: {
    workspaceId: string;
    runIds: readonly string[];
    providerId: string;
    modelId: string;
    signal?: AbortSignal;
  }): Promise<void> {
    const runIds = input.runIds;
    if (
      runIds.length < 1 ||
      new Set(runIds).size !== runIds.length ||
      !ID_PATTERN.test(input.workspaceId)
    )
      throw new Error("Invalid Dreaming batch");
    const runs = runIds.map((id) => this.dreaming.findRun(id));
    if (
      runs.some(
        (run) =>
          !run || run.workspaceId !== input.workspaceId || run.status !== DreamingRunStatus.PENDING,
      )
    )
      throw new Error("Dreaming batch is not pending");
    const batchRuns = runs.filter((run): run is NonNullable<typeof run> => run !== null);
    if (batchRuns.length !== runIds.length) throw new Error("Dreaming run missing");
    const first = batchRuns[0];
    if (!first) throw new Error("Dreaming batch is empty");
    const resolved = await this.providers.resolveRunModel(input.providerId, input.modelId);
    const signal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(DREAMING_TIMEOUT_MS)])
      : AbortSignal.timeout(DREAMING_TIMEOUT_MS);
    signal.throwIfAborted();
    const settings = this.memories.getSettings();
    if (!settings.generateMemories) throw new Error("Dreaming learning is disabled");
    const claimedProvisional = this.dreaming.claimPendingRuns(
      runIds,
      input.workspaceId,
      Date.now(),
    );
    if (!claimedProvisional) throw new Error("Dreaming batch already claimed");

    const runEvents = new Map<string, readonly HarnessEvent[]>();
    const runsBySession = new Map<string, DreamingRunRecord[]>();
    for (const run of batchRuns) {
      const list = runsBySession.get(run.sessionId) ?? [];
      list.push(run);
      runsBySession.set(run.sessionId, list);
    }

    let activeRunIds: string[] = [];
    const validRunsBySession = new Map<string, DreamingRunRecord[]>();
    try {
      await this.loadBatchRunEvents(runsBySession, runEvents, validRunsBySession, signal);
      activeRunIds = [...validRunsBySession.values()].flat().map((run) => run.runId);
    } catch (error: unknown) {
      this.dreaming.failConsolidation(runIds, Date.now());
      throw error;
    }
    if (activeRunIds.length === 0) {
      return;
    }
    const primaryRunId = activeRunIds[0];
    if (!primaryRunId) return;

    let directory: string | null = null;
    let contextDir: string | null = null;
    let published = false;
    const startedAt = Date.now();
    const readRuns = new Set<string>();
    const readEvents = new Set<string>();
    const readProgress = new Map<string, DreamingRunReadProgress>();
    let toolCalls = 0;
    let lastToolName: string | undefined;
    let toolLimitReason: string | undefined;
    let stopReason: string | undefined;
    let modelError: string | undefined;

    try {
      const currentWiki = this.dreaming.findWiki(input.workspaceId);
      if (currentWiki && !DREAMING_DIRECTORY_ID_PATTERN.test(currentWiki.directoryId))
        throw new Error("Invalid Wiki directory");
      const workspaceDir = join(this.root, "dreaming", input.workspaceId);
      const originalFiles = await readWiki(
        currentWiki ? join(workspaceDir, currentWiki.directoryId) : null,
      );
      // 正式注入上下文仅由 Dreaming 单写者维护；兼容清理旧版本可能遗留的临时区块。
      const expectedContextDirectoryId =
        this.dreaming.findContext(input.workspaceId)?.directoryId ?? null;
      const contextVersion = expectedContextDirectoryId
        ? this.dreaming.findContextVersion(input.workspaceId, expectedContextDirectoryId)
        : null;
      if (expectedContextDirectoryId && contextVersion === null)
        throw new Error("Dreaming context version not found");
      const currentContext = expectedContextDirectoryId
        ? await readContextFile(
            contextDirectory(this.root, input.workspaceId, expectedContextDirectoryId),
          )
        : null;
      const cleanCurrentContext = currentContext
        ? stripRecordedMemorySection(currentContext)
        : null;
      const initialContextContent = cleanCurrentContext?.trim()
        ? cleanCurrentContext
        : DEFAULT_MEMORY_CONTEXT;
      const originalContext = currentContext?.trim() ? currentContext : DEFAULT_MEMORY_CONTEXT;
      const bootstrap = !originalFiles.has("index.md") || expectedContextDirectoryId === null;
      const sessionRunIdsMap = new Map<string, readonly string[]>(
        [...validRunsBySession.entries()].map(([sessionId, list]) => [
          sessionId,
          list.map((item) => item.runId),
        ]),
      );
      const runWithConcurrency = createConcurrencyGate(MAX_CONCURRENT_SESSION_AGENTS);
      // 缓存已完成且无特殊 focus 的 Session 审计报告；若主 Agent 遇瞬时网络故障重试，直接复用子 Agent 成果。
      const sessionReviewCache = new Map<string, DreamingSessionReviewReport>();

      let files = new Map<string, string>();
      let contextDraft = { content: initialContextContent };
      let changes: DreamingMemoryChange[] = [];
      let globalCandidates: GlobalDreamingCandidate[] = [];

      for (let mainAttempt = 1; mainAttempt <= MAX_TRANSIENT_ATTEMPTS; mainAttempt += 1) {
        files = new Map(originalFiles);
        if (!files.has("index.md")) files.set("index.md", EMPTY_WIKI_INDEX);
        contextDraft = { content: initialContextContent };
        changes = [];
        globalCandidates = [];
        toolLimitReason = undefined;
        stopReason = undefined;
        modelError = undefined;

        let abortAgent = () => {};
        const tools = createDreamingTools({
          input: { workspaceId: input.workspaceId },
          signal,
          runs: runEvents,
          provisionalMemories: claimedProvisional,
          readRuns,
          readEvents,
          readProgress,
          files,
          context: contextDraft,
          changes,
          globalCandidates,
          sessions: this.sessions,
          events: this.events,
          memories: this.memories,
          memoryStore: this.memoryStore,
          dreaming: this.dreaming,
          projectEventData: textData,
          projectRunEventData: compactRunEventData,
          onLimit: (reason) => {
            toolLimitReason = reason;
            abortAgent();
          },
          onToolCall: ({ calls, toolName }) => {
            toolCalls = calls;
            lastToolName = toolName;
          },
          reviewSession: ({ focus, sessionId }) => {
            if (focus === undefined) {
              const cached = sessionReviewCache.get(sessionId);
              if (cached) return Promise.resolve(cached);
            }
            return runWithConcurrency(signal, async () => {
              const sessionRuns = validRunsBySession.get(sessionId);
              if (!sessionRuns?.length)
                throw new Error("Session has no eligible runs in this batch");
              const sessionRunEvents = new Map<string, readonly HarnessEvent[]>();
              for (const run of sessionRuns) {
                const eventsForRun = runEvents.get(run.runId);
                if (eventsForRun) sessionRunEvents.set(run.runId, eventsForRun);
              }
              const sessionProvisionals = claimedProvisional.filter(
                (item) => item.sessionId === sessionId,
              );
              const report = await this.runSessionReviewer({
                bootstrap,
                contextSnapshot: contextDraft.content,
                ...(focus === undefined ? {} : { focus }),
                provisionalMemories: sessionProvisionals,
                resolved,
                sessionId,
                sessionRunEvents,
                sessionRuns,
                sharedReadEvents: readEvents,
                sharedReadProgress: readProgress,
                sharedReadRuns: readRuns,
                signal,
                wikiSnapshot: new Map(files),
                workspaceId: input.workspaceId,
              });
              if (focus === undefined) sessionReviewCache.set(sessionId, report);
              return report;
            });
          },
        });

        const agentSessionId = randomUUID();
        const agent = createAgent({
          messages: [],
          model: resolved.model,
          sessionId: agentSessionId,
          systemPrompt: bootstrap
            ? `${DREAMING_AGENT_PROMPT}\n${DREAMING_BOOTSTRAP_PROMPT}`
            : DREAMING_AGENT_PROMPT,
          streamFn: resolved.streamFn,
          tools,
        });
        agent.transformContext = createDreamingContextTransformer({
          errorPrefix: "DREAMING_CONTEXT_EXCEEDED",
          getPlanContract: () =>
            buildCoordinatorProgressContract({
              changes,
              readRuns,
              sessionRuns: sessionRunIdsMap,
              workspaceId: input.workspaceId,
            }),
          getSystemPrompt: () => agent.state.systemPrompt,
          getTools: () => agent.state.tools,
          model: resolved.model,
          sessionId: agentSessionId,
          streamFn: resolved.streamFn,
        });

        const abort = () => agent.abort();
        abortAgent = abort;
        signal.addEventListener("abort", abort, { once: true });
        try {
          await agent.prompt(
            JSON.stringify({
              provisionalMemories: claimedProvisional.map((item) => ({
                applicability: item.applicability,
                content: item.content,
                createdAt: item.createdAt,
                evidenceStatus: item.evidenceStatus,
                id: item.id,
                inBatchRuns: runEvents.has(item.runId),
                runId: item.runId,
                sessionId: item.sessionId,
              })),
              sessions: [...validRunsBySession.entries()].map(([sessionId, list]) => ({
                provisionalCount: claimedProvisional.filter((item) => item.sessionId === sessionId)
                  .length,
                runs: list.map((run) => ({
                  eventCount: runEvents.get(run.runId)?.length ?? 0,
                  finishedAt: run.finishedAt,
                  runId: run.runId,
                  startedAt: run.startedAt,
                })),
                sessionId,
              })),
              workspaceId: input.workspaceId,
            }),
          );
          signal.throwIfAborted();
          const last = agent.state.messages.at(-1);
          if (last?.role !== "assistant" || last.stopReason !== "stop") {
            stopReason = last?.role === "assistant" ? last.stopReason : (last?.role ?? "none");
            modelError = last?.role === "assistant" ? last.errorMessage : undefined;
            const retryable =
              mainAttempt < MAX_TRANSIENT_ATTEMPTS &&
              !signal.aborted &&
              !toolLimitReason &&
              stopReason === "error" &&
              isTransientDreamingModelError(modelError);
            if (retryable) continue;
            throw new Error(toolLimitReason ?? "Dreaming consolidation failed");
          }
          break;
        } catch (error: unknown) {
          const retryable =
            mainAttempt < MAX_TRANSIENT_ATTEMPTS &&
            !signal.aborted &&
            !toolLimitReason &&
            !(error instanceof DreamingTaskError) &&
            error instanceof Error &&
            isTransientDreamingModelError(error.message);
          if (!retryable) throw error;
        } finally {
          signal.removeEventListener("abort", abort);
        }
      }

      if (!activeRunIds.every((runId) => readRuns.has(runId)))
        throw new Error("Dreaming agent did not review every run");

      const claimedProvisionalIds = claimedProvisional.map((item) => item.id);
      const contextContent = contextDraft.content.trim()
        ? contextDraft.content
        : DEFAULT_MEMORY_CONTEXT;
      validateContext(contextContent, files);
      const hasMemoryChanges = changes.some((change) => {
        if (change.expectedRevision === null) return true;
        const memory = this.memoryStore.find(change.memoryId);
        if (!memory || memory.workspaceId !== input.workspaceId) return true;
        return (
          resolveDreamingRevision(
            change,
            memory,
            this.dreaming.findRevision(memory.id, memory.revision),
            this.dreaming.listSources(memory.id, memory.revision),
          ) !== memory.revision
        );
      });
      if (
        !hasMemoryChanges &&
        contextContent === originalContext &&
        expectedContextDirectoryId !== null &&
        files.size === originalFiles.size &&
        [...files].every(([name, content]) => originalFiles.get(name) === content)
      ) {
        this.dreaming.completeConsolidation(
          activeRunIds,
          Date.now(),
          input.workspaceId,
          claimedProvisionalIds,
        );
        this.globalService.enqueue(input.workspaceId, globalCandidates);
        return;
      }

      const references = validateWiki(
        files,
        changes,
        this.memoryStore,
        this.dreaming,
        input.workspaceId,
      );
      const publishNow = Date.now();
      const directoryId = createDreamingDirectoryId(publishNow);
      directory = join(workspaceDir, directoryId);
      await mkdir(directory, { recursive: true });
      for (const [name, content] of files)
        await writeFile(join(directory, name), content, { encoding: "utf8", signal });
      const contextDirectoryId = createDreamingDirectoryId(publishNow);
      contextDir = contextDirectory(this.root, input.workspaceId, contextDirectoryId);
      await mkdir(contextDir, { recursive: true });
      await writeFile(join(contextDir, "context.md"), contextContent, {
        encoding: "utf8",
        signal,
      });
      signal.throwIfAborted();
      this.dreaming.publish({
        workspaceId: input.workspaceId,
        directoryId,
        contextDirectoryId,
        runId: primaryRunId,
        runIds: activeRunIds,
        changes,
        references,
        provisionalIds: claimedProvisionalIds,
        expectedDirectoryId: currentWiki?.directoryId ?? null,
        expectedContextDirectoryId,
        now: publishNow,
      });
      published = true;
      this.globalService.enqueue(input.workspaceId, globalCandidates);
    } catch (error: unknown) {
      if (!published) {
        this.dreaming.failConsolidation(activeRunIds, Date.now());
        if (directory) await rm(directory, { recursive: true, force: true });
        if (contextDir) await rm(contextDir, { recursive: true, force: true });
      }
      const details = toDreamingFailureDetails(error, {
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(lastToolName === undefined ? {} : { lastToolName }),
        ...(modelError === undefined ? {} : { modelError }),
        reviewedRuns: readRuns.size,
        ...(stopReason === undefined ? {} : { stopReason }),
        toolCalls,
        totalRuns: activeRunIds.length,
      });
      throw new DreamingTaskError(details.message, details);
    }
  }

  // 按 Session 流式读取 JSONL，单个损坏 Run 单独跳过而不毒化同批正常 Run。
  private async loadBatchRunEvents(
    runsBySession: ReadonlyMap<string, readonly DreamingRunRecord[]>,
    target: Map<string, readonly HarnessEvent[]>,
    validRunsBySession: Map<string, DreamingRunRecord[]>,
    signal: AbortSignal,
  ): Promise<void> {
    for (const [sessionId, sessionRuns] of runsBySession) {
      const sessionRunIds = new Set(sessionRuns.map((run) => run.runId));
      const fastLoaded = await this.events.loadRunEvents(
        sessionId,
        sessionRunIds,
        DREAMING_LOAD_EVENT_TYPES,
        signal,
      );
      let fallbackEvents: readonly HarnessEvent[] | null = null;
      const validRuns: DreamingRunRecord[] = [];
      for (const run of sessionRuns) {
        const candidateEvents = fastLoaded.get(run.runId);
        let selected: HarnessEvent[] | null = null;
        try {
          if (!candidateEvents) throw new Error("Fast load missed run");
          selected = selectRunEvents(candidateEvents, run.runId);
        } catch {
          try {
            fallbackEvents ??= (await this.events.load(sessionId, signal)).events;
            selected = selectRunEvents(fallbackEvents, run.runId);
          } catch (error: unknown) {
            if (signal.aborted) throw error;
            // 隔离单条损坏或缺失边界事件的 Run，不拖垮同批其他正常 Run。
            this.dreaming.skipConsolidatingRun(run.runId, Date.now());
            continue;
          }
        }
        target.set(run.runId, selected);
        validRuns.push(run);
      }
      if (validRuns.length > 0) validRunsBySession.set(sessionId, validRuns);
    }
  }

  // 运行单个 Session 的只读审计子 Agent，遇瞬时网络错误自动重试一次，退出前自动销毁临时笔记目录。
  private async runSessionReviewer(input: {
    bootstrap: boolean;
    contextSnapshot: string;
    focus?: string;
    provisionalMemories: readonly ProvisionalMemory[];
    resolved: ResolvedRunModel;
    sessionId: string;
    sessionRunEvents: ReadonlyMap<string, readonly HarnessEvent[]>;
    sessionRuns: readonly DreamingRunRecord[];
    sharedReadEvents: Set<string>;
    sharedReadProgress: Map<string, DreamingRunReadProgress>;
    sharedReadRuns: Set<string>;
    signal: AbortSignal;
    wikiSnapshot: ReadonlyMap<string, string>;
    workspaceId: string;
  }): Promise<DreamingSessionReviewReport> {
    const maxAttempts = MAX_TRANSIENT_ATTEMPTS;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptSignal = AbortSignal.any([
        input.signal,
        AbortSignal.timeout(SESSION_REVIEW_TIMEOUT_MS),
      ]);
      const scratchpad = new FileDreamingScratchpadStore(
        this.root,
        input.workspaceId,
        randomUUID(),
        attemptSignal,
      );
      const findings: DreamingSessionFinding[] = [];
      const globalCandidates: DreamingSessionGlobalCandidate[] = [];
      const localReadRuns = new Set<string>();
      const localReadEvents = new Set<string>();
      const localReadProgress = new Map<string, DreamingRunReadProgress>();
      const sessionRunIds = input.sessionRuns.map((run) => run.runId);
      let limitReason: string | undefined;
      let abortSubAgent = () => {};

      try {
        const tools = createDreamingSessionTools({
          context: { content: input.contextSnapshot },
          dreaming: this.dreaming,
          events: this.events,
          files: input.wikiSnapshot,
          findings,
          globalCandidates,
          input: { sessionId: input.sessionId, workspaceId: input.workspaceId },
          memories: this.memories,
          memoryStore: this.memoryStore,
          onLimit: (reason) => {
            limitReason = reason;
            abortSubAgent();
          },
          projectEventData: textData,
          projectRunEventData: compactRunEventData,
          provisionalMemories: input.provisionalMemories,
          readEvents: localReadEvents,
          readProgress: localReadProgress,
          readRuns: localReadRuns,
          runs: input.sessionRunEvents,
          scratchpad,
          sessions: this.sessions,
          signal: attemptSignal,
        });

        const subAgentSessionId = randomUUID();
        const subAgent = createAgent({
          messages: [],
          model: input.resolved.model,
          sessionId: subAgentSessionId,
          systemPrompt: input.bootstrap
            ? `${DREAMING_SESSION_AGENT_PROMPT}\n${DREAMING_SESSION_BOOTSTRAP_PROMPT}`
            : DREAMING_SESSION_AGENT_PROMPT,
          streamFn: input.resolved.streamFn,
          tools,
        });
        subAgent.transformContext = createDreamingContextTransformer({
          errorPrefix: "DREAMING_SESSION_CONTEXT_EXCEEDED",
          getPlanContract: () =>
            buildSessionProgressContract({
              findings,
              globalCandidates,
              readProgress: localReadProgress,
              runIds: sessionRunIds,
              scratchpad,
              sessionId: input.sessionId,
            }),
          getSystemPrompt: () => subAgent.state.systemPrompt,
          getTools: () => subAgent.state.tools,
          model: input.resolved.model,
          sessionId: subAgentSessionId,
          streamFn: input.resolved.streamFn,
        });

        const abort = () => subAgent.abort();
        abortSubAgent = abort;
        attemptSignal.addEventListener("abort", abort, { once: true });
        try {
          await subAgent.prompt(
            JSON.stringify({
              ...(input.focus === undefined ? {} : { focus: input.focus }),
              provisionalMemories: input.provisionalMemories.map((item) => ({
                applicability: item.applicability,
                content: item.content,
                createdAt: item.createdAt,
                evidenceStatus: item.evidenceStatus,
                id: item.id,
                inBatchRuns: input.sessionRunEvents.has(item.runId),
                runId: item.runId,
              })),
              runs: input.sessionRuns.map((run) => ({
                eventCount: input.sessionRunEvents.get(run.runId)?.length ?? 0,
                finishedAt: run.finishedAt,
                runId: run.runId,
                startedAt: run.startedAt,
              })),
              sessionId: input.sessionId,
              workspaceId: input.workspaceId,
            }),
          );
          attemptSignal.throwIfAborted();
          const last = subAgent.state.messages.at(-1);
          if (last?.role !== "assistant" || last.stopReason !== "stop") {
            const subStopReason =
              last?.role === "assistant" ? last.stopReason : (last?.role ?? "none");
            const subModelError = last?.role === "assistant" ? last.errorMessage : undefined;
            const retryable =
              attempt < maxAttempts &&
              !input.signal.aborted &&
              !limitReason &&
              subStopReason === "error" &&
              isTransientDreamingModelError(subModelError);
            if (retryable) continue;
            throw new DreamingTaskError(
              limitReason ?? `Session reviewer failed for session ${input.sessionId}`,
              {
                ...(subModelError === undefined ? {} : { modelError: subModelError }),
                reviewedRuns: localReadRuns.size,
                stopReason: subStopReason,
                totalRuns: sessionRunIds.length,
              },
            );
          }

          // 若子 Agent 尚未把全部 Run 翻页读完（nextOffset === null），自动提醒补读一次。
          const incompleteRuns = sessionRunIds.filter(
            (runId) => localReadProgress.get(runId)?.status !== "done",
          );
          if (incompleteRuns.length > 0 && !attemptSignal.aborted) {
            const detailList = incompleteRuns.map((runId) => {
              const progress = localReadProgress.get(runId);
              return {
                nextOffset: progress?.nextOffset ?? 0,
                runId,
                status: progress?.status ?? "unread",
                total: progress?.total ?? 0,
              };
            });
            await subAgent.prompt(
              JSON.stringify({
                incompleteRuns: detailList,
                message:
                  "You stopped before reading all assigned runs to completion (nextOffset === null). Continue calling read_run for every incomplete run until nextOffset is null, update findings if needed, then summarize.",
              }),
            );
            attemptSignal.throwIfAborted();
            const afterNudge = subAgent.state.messages.at(-1);
            if (afterNudge?.role !== "assistant" || afterNudge.stopReason !== "stop") {
              const subStopReason =
                afterNudge?.role === "assistant"
                  ? afterNudge.stopReason
                  : (afterNudge?.role ?? "none");
              const subModelError =
                afterNudge?.role === "assistant" ? afterNudge.errorMessage : undefined;
              const retryable =
                attempt < maxAttempts &&
                !input.signal.aborted &&
                !limitReason &&
                subStopReason === "error" &&
                isTransientDreamingModelError(subModelError);
              if (retryable) continue;
              throw new DreamingTaskError(
                limitReason ?? `Session reviewer continuation failed for session ${input.sessionId}`,
                {
                  ...(subModelError === undefined ? {} : { modelError: subModelError }),
                  reviewedRuns: localReadRuns.size,
                  stopReason: subStopReason,
                  totalRuns: sessionRunIds.length,
                },
              );
            }
          }
        } finally {
          attemptSignal.removeEventListener("abort", abort);
        }

        const stillIncomplete = sessionRunIds.filter(
          (runId) => localReadProgress.get(runId)?.status !== "done",
        );
        if (stillIncomplete.length > 0) {
          throw new DreamingTaskError(
            `Session reviewer did not finish reading all pages of assigned runs in session ${input.sessionId}`,
            {
              reviewedRuns: sessionRunIds.length - stillIncomplete.length,
              totalRuns: sessionRunIds.length,
            },
          );
        }

        // 子 Agent 审计通过后，将其实际读取的 Run、Event 与进度汇入工作区主 Agent 的已验证集合。
        for (const runId of localReadRuns) input.sharedReadRuns.add(runId);
        for (const eventId of localReadEvents) input.sharedReadEvents.add(eventId);
        for (const [runId, progress] of localReadProgress)
          input.sharedReadProgress.set(runId, progress);

        return {
          findings,
          globalCandidates,
          reviewedRunIds: sessionRunIds,
          sessionId: input.sessionId,
          summary: extractAssistantSummary(subAgent.state.messages),
        };
      } catch (error: unknown) {
        lastError = error;
        const shouldRetry =
          attempt < maxAttempts &&
          !attemptSignal.aborted &&
          !input.signal.aborted &&
          !limitReason &&
          !(error instanceof DreamingTaskError) &&
          error instanceof Error &&
          isTransientDreamingModelError(error.message);
        if (!shouldRetry) throw error;
      } finally {
        await scratchpad.cleanup();
      }
    }
    throw lastError ?? new Error("Session reviewer failed");
  }
}
