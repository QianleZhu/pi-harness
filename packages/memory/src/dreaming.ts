// Dreaming 保存的记忆版本及其证据状态。
export const MemoryEvidenceStatus = {
  USER_STATED: "user_stated",
  PRACTICED: "practiced",
  UNVERIFIED: "unverified",
  CONFLICTED: "conflicted",
  SUPERSEDED: "superseded",
} as const;
export type MemoryEvidenceStatus = (typeof MemoryEvidenceStatus)[keyof typeof MemoryEvidenceStatus];

export interface MemoryRevision {
  memoryId: string;
  revision: number;
  content: string;
  applicability: string | null;
  evidenceStatus: MemoryEvidenceStatus;
  createdAt: number;
}

export interface MemoryRevisionSource {
  memoryId: string;
  revision: number;
  sessionId: string;
  runId: string;
  eventId: string;
  eventSeq: number;
}

// 工作区整理提出的跨项目候选，来源指向已验证的会话事件。
export interface GlobalDreamingCandidate {
  content: string;
  applicability: string | null;
  evidence: string;
  sources: Omit<MemoryRevisionSource, "memoryId" | "revision">[];
}

export interface DreamingMemoryChange {
  memoryId: string;
  expectedRevision: number | null;
  content: string;
  applicability: string | null;
  evidenceStatus: MemoryEvidenceStatus;
  sources: Omit<MemoryRevisionSource, "memoryId" | "revision">[];
}

// 全局整理草案仅维护跨项目经验，不涉及用户个性。
export type GlobalDreamingMemoryChange = DreamingMemoryChange;

// Wiki 草案只接受单层 Markdown 文件名。
export const DREAMING_WIKI_NAME_PATTERN = /^(?:index|context|[a-z0-9][a-z0-9_-]{0,63})\.md$/;
// Session 子 Agent 临时工作笔记仅接受单层小写 Markdown 文件名。
export const DREAMING_SCRATCHPAD_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}\.md$/;

// Session 子 Agent 提交的结构化审计发现类型。
export const DreamingFindingKind = {
  CONFIRM: "confirm",
  CORRECT: "correct",
  ADD: "add",
  CONFLICT: "conflict",
  OBSOLETE: "obsolete",
  PROVISIONAL_VERDICT: "provisional_verdict",
} as const;
export type DreamingFindingKind = (typeof DreamingFindingKind)[keyof typeof DreamingFindingKind];

export interface DreamingSessionFinding {
  id: string;
  kind: DreamingFindingKind;
  targetMemoryId: string | null;
  provisionalId: string | null;
  summary: string;
  applicability: string | null;
  evidenceStatus: MemoryEvidenceStatus;
  eventIds: string[];
  suggestion: string;
}

export interface DreamingSessionGlobalCandidate {
  id: string;
  content: string;
  applicability: string | null;
  evidence: string;
  eventIds: string[];
}

export interface DreamingSessionReviewReport {
  sessionId: string;
  reviewedRunIds: string[];
  findings: DreamingSessionFinding[];
  globalCandidates: DreamingSessionGlobalCandidate[];
  summary: string;
}

// 由 daemon 实现的临时外置工作笔记存储接口，子 Agent 退出时由调用方统一销毁。
export interface DreamingScratchpadStore {
  list(): Promise<string[]>;
  read(name: string): Promise<string | null>;
  remove(name: string): Promise<boolean>;
  write(name: string, content: string): Promise<void>;
}

// 在线暂存记忆：仅保留尚未被 Dreaming 审核消化的条目，处理完成后物理删除。
export interface ProvisionalMemory {
  id: string;
  workspaceId: string;
  sessionId: string;
  runId: string;
  content: string;
  applicability: string | null;
  evidenceStatus: MemoryEvidenceStatus;
  createdAt: number;
}

// Agent 在 Run 中主动记录的工作区暂存记忆，后续由 Dreaming 用会话日志校验。
export interface RecordMemoryInput {
  workspaceId: string;
  sessionId: string;
  runId: string;
  content: string;
  applicability: string | null;
  evidenceStatus: MemoryEvidenceStatus;
}

export interface RecordedMemory {
  id: string;
  created: boolean;
}

// 暂存记忆在内存拼装进注入上下文时使用独立预算，不挤压正式 context.md。
export const PROVISIONAL_MEMORY_CONTEXT_BUDGET = 1_000;
// 主动记录的记忆在上下文中单独隔开，仅内存拼装不落盘到 context.md。
export const RECORDED_MEMORY_CONTEXT_HEADING = "## 当前运行记录的长期记忆";

// 一个 Run 在 Dreaming 工作流中的状态。
export const DreamingRunStatus = {
  WAITING: "waiting",
  PENDING: "pending",
  ANALYZING: "analyzing",
  PENDING_CONSOLIDATION: "pending_consolidation",
  CONSOLIDATING: "consolidating",
  COMPLETED: "completed",
  NO_CANDIDATES: "no_candidates",
  FAILED: "failed",
  SKIPPED: "skipped",
} as const;
export type DreamingRunStatus = (typeof DreamingRunStatus)[keyof typeof DreamingRunStatus];
