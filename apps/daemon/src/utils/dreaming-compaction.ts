import {
  type AgentMessage,
  type ContextCompactedData,
  projectContext,
  type StreamFn,
} from "@pi-harness/agent-runtime";
import type {
  DreamingMemoryChange,
  DreamingRunReadProgress,
  DreamingScratchpadStore,
  DreamingSessionFinding,
  DreamingSessionGlobalCandidate,
} from "@pi-harness/memory";
import type { Api, Model } from "@pi-harness/providers";

type DreamingAgentTools = Parameters<typeof projectContext>[0]["tools"];

// 为 Session 只读子 Agent 构建确定性进度契约，压缩历史日志后仍精确保留翻页进度与外置账本索引。
export async function buildSessionProgressContract(input: {
  findings: readonly DreamingSessionFinding[];
  globalCandidates: readonly DreamingSessionGlobalCandidate[];
  readProgress: ReadonlyMap<string, DreamingRunReadProgress>;
  runIds: readonly string[];
  scratchpad: DreamingScratchpadStore;
  sessionId: string;
}): Promise<string> {
  const runLines = input.runIds.map((runId) => {
    const progress = input.readProgress.get(runId);
    if (!progress) return `- [unread] ${runId}`;
    if (progress.status === "done") return `- [done ${progress.total}/${progress.total}] ${runId}`;
    return `- [${progress.status} nextOffset=${progress.nextOffset ?? 0}/${progress.total}] ${runId}`;
  });
  const findingLines = input.findings.map(
    (item) =>
      `- ${item.id} (${item.kind}${item.targetMemoryId ? ` target=${item.targetMemoryId}` : ""}${item.provisionalId ? ` provisional=${item.provisionalId}` : ""}): ${item.summary.slice(0, 120)}`,
  );
  const notes = await input.scratchpad.list();
  const sections = [
    `Dreaming Session Reviewer live state (session=${input.sessionId}):`,
    `Runs progress (${input.runIds.length} total):\n${runLines.join("\n")}`,
    findingLines.length > 0
      ? `Externalized findings ledger (${findingLines.length}, call list_findings for full details):\n${findingLines.join("\n")}`
      : "Externalized findings ledger: 0 findings recorded so far.",
    `Externalized global candidates: ${input.globalCandidates.length}`,
    notes.length > 0
      ? `Externalized scratchpad notes (call read_scratchpad on demand): ${notes.join(", ")}`
      : "Externalized scratchpad notes: none.",
    "After compaction, rely on this live state plus list_runs / list_findings / read_scratchpad instead of re-reading completed run pages.",
  ];
  return sections.join("\n\n");
}

// 为工作区 Dreaming 主 Agent 构建确定性协调状态，确保压缩后不会漏掉未审 Session 或已起草内容。
export function buildCoordinatorProgressContract(input: {
  changes: readonly DreamingMemoryChange[];
  readRuns: ReadonlySet<string>;
  sessionRuns: ReadonlyMap<string, readonly string[]>;
  workspaceId: string;
}): string {
  const sessionLines = [...input.sessionRuns.entries()].map(([sessionId, runIds]) => {
    const reviewed = runIds.filter((runId) => input.readRuns.has(runId)).length;
    const status = reviewed === runIds.length ? "reviewed" : "pending";
    return `- [${status} ${reviewed}/${runIds.length} runs] session=${sessionId}`;
  });
  const remainingRuns = [...input.sessionRuns.values()]
    .flat()
    .filter((runId) => !input.readRuns.has(runId));
  const draftLines = input.changes.map(
    (change) =>
      `- [memory:${change.memoryId}@${change.expectedRevision === null ? 1 : change.expectedRevision + 1}] ${change.content.slice(0, 100)}`,
  );
  return [
    `Workspace Dreaming Coordinator live state (workspace=${input.workspaceId}):`,
    `Sessions status:\n${sessionLines.join("\n")}`,
    remainingRuns.length > 0
      ? `Remaining unreviewed runs (${remainingRuns.length}): ${remainingRuns.join(", ")}`
      : "All pending runs have been reviewed.",
    draftLines.length > 0
      ? `Drafted workspace memories (${draftLines.length}, call list_drafts for exact revisions):\n${draftLines.join("\n")}`
      : "Drafted workspace memories: 0.",
  ].join("\n\n");
}

// 复用 projectContext 并注入 Dreaming 实时状态契约，实现面向读取的专用上下文压缩。
export function createDreamingContextTransformer(input: {
  errorPrefix: string;
  getPlanContract: () => Promise<string | null> | string | null;
  getSystemPrompt: () => string;
  getTools: () => DreamingAgentTools;
  model: Model<Api>;
  sessionId: string;
  streamFn: StreamFn;
}): (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]> {
  let checkpoint: ContextCompactedData | null = null;
  return async (messages, contextSignal) => {
    const planContract = await input.getPlanContract();
    const projected = await projectContext({
      activeRunStartMessageIndex: 0,
      checkpoint,
      messages,
      model: input.model,
      plan: null,
      ...(planContract === null ? {} : { planContract }),
      sessionId: input.sessionId,
      ...(contextSignal === undefined ? {} : { signal: contextSignal }),
      streamFn: input.streamFn,
      systemPrompt: input.getSystemPrompt(),
      todos: null,
      tools: input.getTools(),
    });
    if (projected.error) throw new Error(`${input.errorPrefix}: ${projected.error}`);
    if (projected.compacted) checkpoint = projected.compacted;
    return projected.messages;
  };
}
