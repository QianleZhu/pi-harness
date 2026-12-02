import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type DreamingMemoryChange,
  type DreamingRunStatus,
  type GlobalDreamingMemoryChange,
  MemoryEvidenceStatus,
  MemoryRecordSchema,
  type MemoryRevision,
  type MemoryRevisionSource,
  type ProvisionalMemory,
  type RunMemorySnapshot,
  DreamingRunStatus as RunStatus,
  resolveDreamingRevision,
  type UserProfileItem,
  UserProfileItemSchema,
} from "@pi-harness/memory";
import { formatFtsIndexText } from "@pi-harness/tools";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { recordGlobalMemoryVersion } from "./global-memory-version.js";

// Dreaming 调度记录与候选共同保存，避免状态和候选分离。
export interface DreamingRunRecord {
  runId: string;
  workspaceId: string;
  sessionId: string;
  startGeneration: number;
  status: DreamingRunStatus;
  candidatesJson: string | null;
  startedAt: number;
  finishedAt: number | null;
  updatedAt: number;
}

export interface DreamingWikiRecord {
  workspaceId: string;
  directoryId: string;
  updatedAt: number;
}

// 将 SQLite 的版本数据映射到领域类型。
function mapRevision(row: Record<string, unknown>): MemoryRevision {
  const evidenceStatus = row.evidence_status;
  if (
    typeof evidenceStatus !== "string" ||
    !Object.values(MemoryEvidenceStatus).some((value) => value === evidenceStatus)
  ) {
    throw new Error("Invalid memory evidence status");
  }
  return {
    memoryId: String(row.memory_id),
    revision: Number(row.revision),
    content: String(row.content),
    applicability: row.applicability === null ? null : String(row.applicability),
    evidenceStatus: evidenceStatus as MemoryRevision["evidenceStatus"],
    createdAt: Number(row.created_at),
  };
}

// 将 SQLite 的暂存记忆行映射到领域类型。
function mapProvisionalMemory(row: Record<string, unknown>): ProvisionalMemory {
  const evidenceStatus = row.evidence_status;
  if (
    typeof evidenceStatus !== "string" ||
    !Object.values(MemoryEvidenceStatus).some((value) => value === evidenceStatus)
  ) {
    throw new Error("Invalid provisional memory evidence status");
  }
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    sessionId: String(row.session_id),
    runId: String(row.run_id),
    content: String(row.content),
    applicability: row.applicability === null ? null : String(row.applicability),
    evidenceStatus: evidenceStatus as MemoryEvidenceStatus,
    createdAt: Number(row.created_at),
  };
}

// 管理 Dreaming 的版本、来源、发布指针、在线暂存表和 Run 记录。
export class SqliteDreamingRepository {
  public constructor(private readonly database: DatabaseSync) {}

  // 在同一读取事务中固定 Wiki、上下文指针、所有可见记忆版本以及本 Session 待审暂存记录。
  public captureSnapshot(workspaceId: string, sessionId?: string): RunMemorySnapshot {
    this.database.exec("BEGIN");
    try {
      const wikiDirectoryId = this.findWiki(workspaceId)?.directoryId ?? null;
      const wikiVersionRow = wikiDirectoryId
        ? this.database
            .prepare(
              "SELECT version FROM dreaming_wiki_versions WHERE workspace_id = ? AND directory_id = ?",
            )
            .get(workspaceId, wikiDirectoryId)
        : undefined;
      if (wikiDirectoryId && !wikiVersionRow) throw new Error("Dreaming Wiki version not found");
      const context = this.findContext(workspaceId);
      const contextVersion = context
        ? this.findContextVersion(workspaceId, context.directoryId)
        : null;
      if (context && contextVersion === null) throw new Error("Dreaming context version not found");
      const rows = this.database
        .prepare(`SELECT id, revision FROM memories
        WHERE status = 'saved' AND (scope = 'global' OR workspace_id = ?)`)
        .all(workspaceId);
      const versions = new Map(rows.map((row) => [String(row.id), Number(row.revision)]));
      const global = this.getGlobalVersion();
      const workspaceRow = this.database
        .prepare(`SELECT COALESCE(json_group_array(json_object(
        'id', id, 'content', content, 'scope', scope,
        'workspaceId', workspace_id, 'sourceType', source_type, 'sourceSessionId', source_session_id,
        'revision', revision, 'createdAt', created_at, 'updatedAt', updated_at)), '[]') AS memories_json
        FROM memories WHERE scope = 'workspace' AND workspace_id = ? AND status = 'saved'`)
        .get(workspaceId);
      if (!workspaceRow || typeof workspaceRow.memories_json !== "string")
        throw new Error("Invalid workspace snapshot");
      const workspaceMemories: unknown = JSON.parse(workspaceRow.memories_json);
      if (!Value.Check(Type.Array(MemoryRecordSchema), workspaceMemories))
        throw new Error("Invalid workspace snapshot");
      const profileRow = this.database
        .prepare(`SELECT COALESCE(json_group_array(json_object(
        'id', id, 'facet', facet, 'content', content,
        'createdAt', created_at, 'updatedAt', updated_at)), '[]') AS profiles_json
        FROM (SELECT * FROM user_profiles ORDER BY updated_at DESC, id)`)
        .get();
      if (!profileRow || typeof profileRow.profiles_json !== "string")
        throw new Error("Invalid user profile snapshot");
      const userProfiles: unknown = JSON.parse(profileRow.profiles_json);
      if (!Value.Check(Type.Array(UserProfileItemSchema), userProfiles))
        throw new Error("Invalid user profile snapshot");
      const provisionalMemories = sessionId
        ? this.listSessionProvisionalMemories(workspaceId, sessionId)
        : [];
      this.database.exec("COMMIT");
      return {
        workspaceId,
        ...(sessionId ? { sessionId } : {}),
        contextDirectoryId: context?.directoryId ?? null,
        contextVersion,
        wikiDirectoryId,
        wikiVersion: wikiVersionRow ? Number(wikiVersionRow.version) : null,
        versions,
        globalVersion: global.version,
        globalMemories: global.memories,
        workspaceMemories: workspaceMemories as import("@pi-harness/memory").MemoryRecord[],
        provisionalMemories,
        userProfiles: userProfiles as UserProfileItem[],
      };
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 主 Agent 向在线暂存表追加一条待审工作区记忆，同 Session 重复内容幂等复用。
  public createProvisionalMemory(input: {
    id: string;
    workspaceId: string;
    sessionId: string;
    runId: string;
    content: string;
    normalizedContent: string;
    applicability: string | null;
    evidenceStatus: MemoryEvidenceStatus;
    now: number;
  }): { id: string; created: boolean } {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.database
        .prepare(
          `SELECT id FROM provisional_memories
           WHERE workspace_id = ? AND session_id = ? AND normalized_content = ?
           LIMIT 1`,
        )
        .get(input.workspaceId, input.sessionId, input.normalizedContent);
      if (existing) {
        this.database.exec("COMMIT");
        return {
          id: String(existing.id),
          created: false,
        };
      }
      this.database
        .prepare(
          `INSERT INTO provisional_memories
           (id, workspace_id, session_id, run_id, content, normalized_content, applicability, evidence_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.workspaceId,
          input.sessionId,
          input.runId,
          input.content,
          input.normalizedContent,
          input.applicability,
          input.evidenceStatus,
          input.now,
        );
      this.database.exec("COMMIT");
      return { id: input.id, created: true };
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 仅读取同一 Session 尚未审核的暂存记忆，供同 Session 后续 Run 内存拼装注入。
  public listSessionProvisionalMemories(
    workspaceId: string,
    sessionId: string,
  ): ProvisionalMemory[] {
    return this.database
      .prepare(
        `SELECT * FROM provisional_memories
         WHERE workspace_id = ? AND session_id = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(workspaceId, sessionId)
      .map(mapProvisionalMemory);
  }

  // 读取工作区当前全部待审暂存记忆（含此前失败批次遗留条目）。
  public listWorkspaceProvisionalMemories(workspaceId: string): ProvisionalMemory[] {
    return this.database
      .prepare(
        `SELECT * FROM provisional_memories
         WHERE workspace_id = ?
         ORDER BY session_id, created_at ASC, id ASC`,
      )
      .all(workspaceId)
      .map(mapProvisionalMemory);
  }

  // 会话分叉时，将源会话截断范围内已包含 Run 对应的待审暂存记忆物理拷贝到新会话。
  public copySessionProvisionalMemories(input: {
    workspaceId: string;
    sourceSessionId: string;
    targetSessionId: string;
    includedRunIds: readonly string[];
  }): number {
    if (input.includedRunIds.length === 0) return 0;
    const placeholders = input.includedRunIds.map(() => "?").join(", ");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const sourceRows = this.database
        .prepare(
          `SELECT run_id, content, normalized_content, applicability, evidence_status, created_at
           FROM provisional_memories
           WHERE workspace_id = ? AND session_id = ? AND run_id IN (${placeholders})
           ORDER BY created_at ASC, id ASC`,
        )
        .all(input.workspaceId, input.sourceSessionId, ...input.includedRunIds);

      if (sourceRows.length === 0) {
        this.database.exec("COMMIT");
        return 0;
      }

      const insert = this.database.prepare(
        `INSERT INTO provisional_memories
         (id, workspace_id, session_id, run_id, content, normalized_content, applicability, evidence_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const seenNormalized = new Set<string>();
      let copied = 0;
      for (const row of sourceRows) {
        const normalizedContent = String(row.normalized_content);
        if (seenNormalized.has(normalizedContent)) continue;
        seenNormalized.add(normalizedContent);
        insert.run(
          randomUUID(),
          input.workspaceId,
          input.targetSessionId,
          String(row.run_id),
          String(row.content),
          normalizedContent,
          row.applicability === null ? null : String(row.applicability),
          String(row.evidence_status),
          Number(row.created_at),
        );
        copied += 1;
      }
      this.database.exec("COMMIT");
      return copied;
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 读取当前跨项目全局记忆发布版本及其不可变副本。
  public getGlobalVersion(): {
    version: number;
    memories: import("@pi-harness/memory").MemoryRecord[];
  } {
    const row = this.database
      .prepare(
        "SELECT version, memories_json FROM global_memory_versions ORDER BY version DESC LIMIT 1",
      )
      .get();
    if (!row || typeof row.memories_json !== "string")
      throw new Error("Global memory version not found");
    const memories: unknown = JSON.parse(row.memories_json);
    if (!Value.Check(Type.Array(MemoryRecordSchema), memories))
      throw new Error("Invalid global memory version");
    return {
      version: Number(row.version),
      memories: memories as import("@pi-harness/memory").MemoryRecord[],
    };
  }

  // 原子提交全局草案、来源、索引和发布副本。
  public publishGlobal(input: {
    expectedVersion: number;
    changes: readonly GlobalDreamingMemoryChange[];
    now: number;
  }): boolean {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      if (this.getGlobalVersion().version !== input.expectedVersion) {
        this.database.exec("ROLLBACK");
        return false;
      }
      let changed = false;
      for (const change of input.changes) {
        const content = change.content.trim().replaceAll(/\s+/g, " ");
        if (!content || content.length > 500 || !change.sources.length)
          throw new Error("Invalid global memory change");
        const normalized = content.toLocaleLowerCase();
        const duplicate = this.database
          .prepare(
            `SELECT id FROM memories
             WHERE scope = 'global' AND workspace_id IS NULL AND status = 'saved'
               AND normalized_content = ? AND id <> ?`,
          )
          .get(normalized, change.memoryId);
        if (duplicate) throw new Error("Duplicate global memory content");
        let revision = 1;
        if (change.expectedRevision === null) {
          this.database
            .prepare(`INSERT INTO memories
            (id, content, normalized_content, scope, workspace_id, status, source_type, source_session_id, revision, created_at, updated_at)
            VALUES (?, ?, ?, 'global', NULL, 'saved', 'session', ?, 1, ?, ?)`)
            .run(
              change.memoryId,
              content,
              normalized,
              change.sources[0]?.sessionId ?? null,
              input.now,
              input.now,
            );
        } else {
          const current = this.database
            .prepare(
              "SELECT * FROM memories WHERE id = ? AND scope = 'global' AND status = 'saved'",
            )
            .get(change.memoryId);
          if (!current || current.revision !== change.expectedRevision)
            throw new Error("Global memory revision conflict");
          this.database
            .prepare(`INSERT OR IGNORE INTO memory_revisions
            (memory_id, revision, content, applicability, evidence_status, created_at)
            VALUES (?, ?, ?, NULL, 'user_stated', ?)`)
            .run(
              change.memoryId,
              change.expectedRevision,
              String(current.content),
              Number(current.updated_at),
            );
          revision = resolveDreamingRevision(
            change,
            { content: String(current.content), revision: change.expectedRevision },
            this.findRevision(change.memoryId, change.expectedRevision),
            this.listSources(change.memoryId, change.expectedRevision),
          );
          if (revision === change.expectedRevision) continue;
          this.database
            .prepare(
              "UPDATE memories SET content = ?, normalized_content = ?, revision = ?, updated_at = ? WHERE id = ?",
            )
            .run(content, normalized, revision, input.now, change.memoryId);
          this.database
            .prepare("DELETE FROM memory_search WHERE memory_id = ?")
            .run(change.memoryId);
        }
        changed = true;
        this.database
          .prepare("INSERT INTO memory_search (memory_id, content) VALUES (?, ?)")
          .run(change.memoryId, formatFtsIndexText(content));
        this.createRevision({
          memoryId: change.memoryId,
          revision,
          content,
          applicability: change.applicability,
          evidenceStatus: change.evidenceStatus,
          createdAt: input.now,
        });
        if (change.expectedRevision !== null)
          this.database
            .prepare(`INSERT INTO memory_revision_sources
          (memory_id, revision, session_id, run_id, event_id, event_seq)
          SELECT memory_id, ?, session_id, run_id, event_id, event_seq FROM memory_revision_sources WHERE memory_id = ? AND revision = ?`)
            .run(revision, change.memoryId, change.expectedRevision);
        for (const source of change.sources)
          this.database
            .prepare(`INSERT OR IGNORE INTO memory_revision_sources
          (memory_id, revision, session_id, run_id, event_id, event_seq) VALUES (?, ?, ?, ?, ?, ?)`)
            .run(
              change.memoryId,
              revision,
              source.sessionId,
              source.runId,
              source.eventId,
              source.eventSeq,
            );
      }
      if (changed) recordGlobalMemoryVersion(this.database, input.now);
      this.database.exec("COMMIT");
      return true;
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 读取持久化的开启代次。
  public getGeneration(): number {
    const row = this.database
      .prepare("SELECT value FROM app_settings WHERE key = 'dreaming_generation'")
      .get();
    const generation = Number(row?.value);
    if (!Number.isSafeInteger(generation) || generation < 1)
      throw new Error("Invalid Dreaming generation");
    return generation;
  }

  // 读取独立 Dreaming 模型；未配置时调度器保持待处理状态。
  public getModel(): { providerId: string; modelId: string } | null {
    const row = this.database
      .prepare("SELECT value FROM app_settings WHERE key = 'dreaming_model'")
      .get();
    if (!row) return null;
    if (typeof row.value !== "string") throw new Error("Invalid Dreaming model setting");
    const value: unknown = JSON.parse(row.value);
    if (
      typeof value !== "object" ||
      value === null ||
      !("providerId" in value) ||
      !("modelId" in value) ||
      typeof value.providerId !== "string" ||
      !value.providerId ||
      typeof value.modelId !== "string" ||
      !value.modelId
    ) {
      throw new Error("Invalid Dreaming model setting");
    }
    return { providerId: value.providerId, modelId: value.modelId };
  }

  // 保存或清除 Dreaming 专用模型。
  public setModel(model: { providerId: string; modelId: string } | null, updatedAt: number): void {
    if (model === null) {
      this.database.prepare("DELETE FROM app_settings WHERE key = 'dreaming_model'").run();
      return;
    }
    this.database
      .prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('dreaming_model', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(JSON.stringify(model), updatedAt);
  }

  // 在 Run 开始时仅检查生成记忆开关，关闭时新 Run 不进入待整理队列。
  public recordRunStart(input: {
    runId: string;
    workspaceId: string;
    sessionId: string;
    timestamp: number;
  }): void {
    const settings = this.database.prepare("SELECT key, value FROM memory_settings").all();
    const enabled = (key: string) => settings.find((row) => row.key === key)?.value !== 0;
    if (!enabled("generate_memories")) return;
    this.database
      .prepare(`INSERT OR IGNORE INTO dreaming_runs
      (run_id, workspace_id, session_id, start_generation, status, candidates_json, started_at, finished_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?)`)
      .run(
        input.runId,
        input.workspaceId,
        input.sessionId,
        this.getGeneration(),
        RunStatus.WAITING,
        input.timestamp,
        input.timestamp,
      );
  }

  // 已登记的 Run 结束时正常转为待整理；中途关闭开关不影响已开始的 Run，只阻止后续启动新的整理。
  public recordRunEnd(runId: string, timestamp: number): void {
    const run = this.findRun(runId);
    if (!run || run.status !== RunStatus.WAITING) return;
    this.database
      .prepare(
        "UPDATE dreaming_runs SET status = ?, finished_at = ?, updated_at = ? WHERE run_id = ? AND status = ?",
      )
      .run(RunStatus.PENDING, timestamp, timestamp, runId, RunStatus.WAITING);
  }

  // 按 Session 分组并按启动顺序读取待处理 Run，供单个工作区 Agent 依次处理。
  public listPendingRuns(): DreamingRunRecord[] {
    const rows = this.database
      .prepare(
        "SELECT run_id FROM dreaming_runs WHERE status = ? ORDER BY session_id, started_at, run_id",
      )
      .all(RunStatus.PENDING);
    return rows.flatMap((row) => {
      const run = this.findRun(String(row.run_id));
      return run ? [run] : [];
    });
  }

  // 同一事务领取待整理的 Run 与工作区当前全部待审暂存记录（含此前失败批次遗留条目）。
  public claimPendingRuns(
    runIds: readonly string[],
    workspaceId: string,
    updatedAt: number,
  ): ProvisionalMemory[] | null {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const update = this.database.prepare(
        "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE run_id = ? AND workspace_id = ? AND status = ?",
      );
      for (const runId of runIds) {
        if (
          update.run(RunStatus.CONSOLIDATING, updatedAt, runId, workspaceId, RunStatus.PENDING)
            .changes !== 1
        ) {
          this.database.exec("ROLLBACK");
          return null;
        }
      }
      const provisionalMemories = this.listWorkspaceProvisionalMemories(workspaceId);
      this.database.exec("COMMIT");
      return provisionalMemories;
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 标记单个损坏或无法定位边界的整理中 Run 为跳过，避免毒化整批正常 Run。
  public skipConsolidatingRun(runId: string, updatedAt: number): void {
    this.database
      .prepare(
        "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE run_id = ? AND status = ?",
      )
      .run(RunStatus.SKIPPED, updatedAt, runId, RunStatus.CONSOLIDATING);
  }

  // 本批整理失败时同步清除候选并终结所有 Run；暂存记录保持 pending 留待下次正常整理顺带审核。
  public failConsolidation(runIds: readonly string[], updatedAt: number): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const update = this.database.prepare(
        "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE run_id = ? AND status = ?",
      );
      for (const runId of runIds)
        update.run(RunStatus.FAILED, updatedAt, runId, RunStatus.CONSOLIDATING);
      this.database.exec("COMMIT");
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 在调用方事务内物理删除本批认领的暂存记录，绝不触碰整理期间新写入的暂存记录。
  private deleteProvisionalMemories(workspaceId: string, ids: readonly string[]): void {
    if (!ids.length) return;
    const remove = this.database.prepare(
      "DELETE FROM provisional_memories WHERE id = ? AND workspace_id = ?",
    );
    for (const id of ids) {
      remove.run(id, workspaceId);
    }
  }

  // 无需更新正式记忆或 Wiki 时原子完成整批 Run，并物理删除本批认领的暂存记录。
  public completeConsolidation(
    runIds: readonly string[],
    updatedAt: number,
    workspaceId?: string,
    provisionalIds: readonly string[] = [],
  ): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const update = this.database.prepare(
        "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE run_id = ? AND status = ?",
      );
      for (const runId of runIds) {
        if (
          update.run(RunStatus.COMPLETED, updatedAt, runId, RunStatus.CONSOLIDATING).changes !== 1
        )
          throw new Error("Dreaming batch is not consolidating");
      }
      if (workspaceId && provisionalIds.length) {
        this.deleteProvisionalMemories(workspaceId, provisionalIds);
      }
      this.database.exec("COMMIT");
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  // 查询尚未观察到结束事件的 Run，供启动恢复核对 JSONL。
  public listWaitingRuns(): DreamingRunRecord[] {
    const rows = this.database
      .prepare("SELECT run_id FROM dreaming_runs WHERE status = ?")
      .all(RunStatus.WAITING);
    return rows.flatMap((row) => {
      const run = this.findRun(String(row.run_id));
      return run ? [run] : [];
    });
  }

  // 标记无法在 Session JSONL 中恢复的 Run。
  public skipWaitingRun(runId: string, updatedAt: number): void {
    this.database
      .prepare(
        "UPDATE dreaming_runs SET status = ?, updated_at = ? WHERE run_id = ? AND status = ?",
      )
      .run(RunStatus.SKIPPED, updatedAt, runId, RunStatus.WAITING);
  }

  // 重启时终结中断的后台调用，未开始的分析仍保留待调度状态。
  public failInterrupted(updatedAt: number): void {
    this.database
      .prepare(
        "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE status IN (?, ?)",
      )
      .run(RunStatus.FAILED, updatedAt, RunStatus.ANALYZING, RunStatus.CONSOLIDATING);
  }

  // 写入新的记忆版本，不覆盖已有版本。
  public createRevision(revision: MemoryRevision): void {
    this.database
      .prepare(`INSERT INTO memory_revisions
      (memory_id, revision, content, applicability, evidence_status, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        revision.memoryId,
        revision.revision,
        revision.content,
        revision.applicability,
        revision.evidenceStatus,
        revision.createdAt,
      );
  }

  // 按版本读取摘要。
  public findRevision(memoryId: string, revision: number): MemoryRevision | null {
    const row = this.database
      .prepare("SELECT * FROM memory_revisions WHERE memory_id = ? AND revision = ?")
      .get(memoryId, revision);
    return row === undefined ? null : mapRevision(row);
  }

  // 将事件关联到记忆版本。
  public addSource(source: MemoryRevisionSource): void {
    this.database
      .prepare(`INSERT INTO memory_revision_sources
      (memory_id, revision, session_id, run_id, event_id, event_seq) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        source.memoryId,
        source.revision,
        source.sessionId,
        source.runId,
        source.eventId,
        source.eventSeq,
      );
  }

  // 读取记忆版本关联的事件来源。
  public listSources(memoryId: string, revision: number): MemoryRevisionSource[] {
    return this.database
      .prepare(
        "SELECT * FROM memory_revision_sources WHERE memory_id = ? AND revision = ? ORDER BY session_id, event_seq",
      )
      .all(memoryId, revision)
      .map((row) => ({
        memoryId: String(row.memory_id),
        revision: Number(row.revision),
        sessionId: String(row.session_id),
        runId: String(row.run_id),
        eventId: String(row.event_id),
        eventSeq: Number(row.event_seq),
      }));
  }

  // 获取工作区当前发布的上下文目录指针。
  public findContext(workspaceId: string): { directoryId: string; updatedAt: number } | null {
    const row = this.database
      .prepare("SELECT directory_id, updated_at FROM dreaming_context WHERE workspace_id = ?")
      .get(workspaceId);
    return row === undefined
      ? null
      : { directoryId: String(row.directory_id), updatedAt: Number(row.updated_at) };
  }

  // 读取上下文目录对应的已发布版本号。
  public findContextVersion(workspaceId: string, directoryId: string): number | null {
    const row = this.database
      .prepare(
        `SELECT MAX(version) AS version FROM dreaming_context_versions
        WHERE workspace_id = ? AND directory_id = ?`,
      )
      .get(workspaceId, directoryId);
    return row?.version === null || row?.version === undefined ? null : Number(row.version);
  }

  // 查询未发布上下文目录，供恢复清理使用。
  public hasContextVersion(workspaceId: string, directoryId: string): boolean {
    return (
      this.database
        .prepare(
          "SELECT 1 FROM dreaming_context_versions WHERE workspace_id = ? AND directory_id = ?",
        )
        .get(workspaceId, directoryId) !== undefined
    );
  }

  // 在调用方事务内写入新的上下文版本并移动指针。
  private saveContext(input: { workspaceId: string; directoryId: string; now: number }): void {
    this.database
      .prepare(`INSERT INTO dreaming_context_versions
      (workspace_id, version, directory_id, created_at)
      VALUES (?, (SELECT COALESCE(MAX(version), 0) + 1 FROM dreaming_context_versions WHERE workspace_id = ?), ?, ?)`)
      .run(input.workspaceId, input.workspaceId, input.directoryId, input.now);
    this.database
      .prepare(`INSERT INTO dreaming_context (workspace_id, directory_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET directory_id = excluded.directory_id, updated_at = excluded.updated_at`)
      .run(input.workspaceId, input.directoryId, input.now);
  }

  // 获取工作区当前发布的 Wiki 目录。
  public findWiki(workspaceId: string): DreamingWikiRecord | null {
    const row = this.database
      .prepare("SELECT * FROM dreaming_wiki WHERE workspace_id = ?")
      .get(workspaceId);
    return row === undefined
      ? null
      : {
          workspaceId: String(row.workspace_id),
          directoryId: String(row.directory_id),
          updatedAt: Number(row.updated_at),
        };
  }

  // 保存工作区当前发布的 Wiki 指针。
  public saveWiki(wiki: DreamingWikiRecord): void {
    // 已发布目录作为稳定版本保留，未发布目录可在恢复时清理。
    this.database
      .prepare(`INSERT OR IGNORE INTO dreaming_wiki_versions
      (workspace_id, version, directory_id, created_at)
      VALUES (?, (SELECT COALESCE(MAX(version), 0) + 1 FROM dreaming_wiki_versions WHERE workspace_id = ?), ?, ?)`)
      .run(wiki.workspaceId, wiki.workspaceId, wiki.directoryId, wiki.updatedAt);
    this.database
      .prepare(`INSERT INTO dreaming_wiki (workspace_id, directory_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET directory_id = excluded.directory_id, updated_at = excluded.updated_at`)
      .run(wiki.workspaceId, wiki.directoryId, wiki.updatedAt);
  }

  // 查询已发布的 Wiki 版本，供恢复清理和 Run 按版本读取。
  public hasWikiVersion(workspaceId: string, directoryId: string): boolean {
    return (
      this.database
        .prepare("SELECT 1 FROM dreaming_wiki_versions WHERE workspace_id = ? AND directory_id = ?")
        .get(workspaceId, directoryId) !== undefined
    );
  }

  // 保存 Run 处理状态与候选。
  public saveRun(run: DreamingRunRecord): void {
    this.database
      .prepare(`INSERT INTO dreaming_runs
      (run_id, workspace_id, session_id, start_generation, status, candidates_json, started_at, finished_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET status = excluded.status, candidates_json = excluded.candidates_json,
        finished_at = excluded.finished_at, updated_at = excluded.updated_at`)
      .run(
        run.runId,
        run.workspaceId,
        run.sessionId,
        run.startGeneration,
        run.status,
        run.candidatesJson,
        run.startedAt,
        run.finishedAt,
        run.updatedAt,
      );
  }

  // 读取 Run 的处理状态与候选。
  public findRun(runId: string): DreamingRunRecord | null {
    const row = this.database.prepare("SELECT * FROM dreaming_runs WHERE run_id = ?").get(runId);
    if (row === undefined) return null;
    return {
      runId: String(row.run_id),
      workspaceId: String(row.workspace_id),
      sessionId: String(row.session_id),
      startGeneration: Number(row.start_generation),
      status: String(row.status) as DreamingRunStatus,
      candidatesJson: row.candidates_json === null ? null : String(row.candidates_json),
      startedAt: Number(row.started_at),
      finishedAt: row.finished_at === null ? null : Number(row.finished_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // 在调用方事务内写入工作区记忆、版本、来源和索引。
  private applyWorkspaceMemoryChange(input: {
    workspaceId: string;
    change: DreamingMemoryChange;
    defaultSessionId: string;
    now: number;
  }): { memoryId: string; revision: number; created: boolean } {
    const { change, workspaceId } = input;
    const content = change.content.trim().replaceAll(/\s+/g, " ");
    if (!content || content.length > 500) throw new Error("Invalid memory content");
    const normalized = content.toLocaleLowerCase();
    const expectedRevision = change.expectedRevision;
    let targetMemoryId = change.memoryId;
    let created = expectedRevision === null;
    let baseRevision: number | null = null;
    let revision = 1;
    let existingRow: Record<string, unknown> | undefined;
    if (created) {
      // 若新建草案与现有工作区记忆规范化正文完全重复，改为向既有记忆追加来源与修订，避免触发唯一索引崩溃。
      existingRow = this.database
        .prepare(
          `SELECT * FROM memories
           WHERE scope = 'workspace' AND workspace_id = ? AND status = 'saved'
             AND normalized_content = ?
           LIMIT 1`,
        )
        .get(workspaceId, normalized);
      if (existingRow) {
        created = false;
        targetMemoryId = String(existingRow.id);
      }
    }
    if (created) {
      this.database
        .prepare(`INSERT INTO memories
        (id, content, normalized_content, scope, workspace_id, status, source_type, source_session_id, revision, created_at, updated_at)
        VALUES (?, ?, ?, 'workspace', ?, 'saved', 'session', ?, 1, ?, ?)`)
        .run(
          targetMemoryId,
          content,
          normalized,
          workspaceId,
          change.sources[0]?.sessionId ?? input.defaultSessionId,
          input.now,
          input.now,
        );
    } else {
      const current =
        existingRow ??
        this.database
          .prepare(
            "SELECT * FROM memories WHERE id = ? AND workspace_id = ? AND scope = 'workspace'",
          )
          .get(targetMemoryId, workspaceId);
      if (!current) throw new Error("Dreaming memory not found");
      // 若更新后的正文与另一条不同 ID 的工作区记忆重复，拒绝静默覆盖。
      const conflicting = this.database
        .prepare(
          `SELECT id FROM memories
           WHERE scope = 'workspace' AND workspace_id = ? AND status = 'saved'
             AND normalized_content = ? AND id <> ?
           LIMIT 1`,
        )
        .get(workspaceId, normalized, targetMemoryId);
      if (conflicting) throw new Error("Duplicate workspace memory content");
      // 主 Agent 可能在整理期间写入新版本；以最新版本为基准重新判断是否需要更新。
      baseRevision = Number(current.revision);
      this.database
        .prepare(`INSERT OR IGNORE INTO memory_revisions
        (memory_id, revision, content, applicability, evidence_status, created_at) VALUES (?, ?, ?, NULL, 'unverified', ?)`)
        .run(targetMemoryId, baseRevision, String(current.content), Number(current.updated_at));
      // 来源集合发生变化时也发布新版本，旧版本的来源保持不变。
      const previous = this.findRevision(targetMemoryId, baseRevision);
      revision = resolveDreamingRevision(
        change,
        { content: String(current.content), revision: baseRevision },
        previous,
        this.listSources(targetMemoryId, baseRevision),
      );
      if (revision === baseRevision) return { created: false, memoryId: targetMemoryId, revision };
      this.database
        .prepare(
          `UPDATE memories SET content = ?, normalized_content = ?, revision = ?, updated_at = ? WHERE id = ?`,
        )
        .run(content, normalized, revision, input.now, targetMemoryId);
      this.database.prepare("DELETE FROM memory_search WHERE memory_id = ?").run(targetMemoryId);
    }
    this.database
      .prepare("INSERT INTO memory_search (memory_id, content) VALUES (?, ?)")
      .run(targetMemoryId, formatFtsIndexText(content));
    this.createRevision({
      memoryId: targetMemoryId,
      revision,
      content,
      applicability: change.applicability,
      evidenceStatus: change.evidenceStatus,
      createdAt: input.now,
    });
    if (baseRevision !== null) {
      // 新版本保留此前可追溯的来源。
      this.database
        .prepare(`INSERT INTO memory_revision_sources (memory_id, revision, session_id, run_id, event_id, event_seq)
        SELECT memory_id, ?, session_id, run_id, event_id, event_seq FROM memory_revision_sources WHERE memory_id = ? AND revision = ?`)
        .run(revision, targetMemoryId, baseRevision);
    }
    for (const source of change.sources)
      this.database
        .prepare(`INSERT OR IGNORE INTO memory_revision_sources
        (memory_id, revision, session_id, run_id, event_id, event_seq) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(
          targetMemoryId,
          revision,
          source.sessionId,
          source.runId,
          source.eventId,
          source.eventSeq,
        );
    return { created, memoryId: targetMemoryId, revision };
  }

  // 将草案的记忆、来源、索引、上下文、Wiki 指针、Run 状态作为一个事务发布，并物理删除本批认领的暂存记录。
  public publish(input: {
    workspaceId: string;
    directoryId: string;
    contextDirectoryId: string;
    runId: string;
    runIds?: readonly string[];
    changes: DreamingMemoryChange[];
    references?: { memoryId: string; revision: number; isCurrent: boolean }[];
    provisionalIds?: readonly string[];
    expectedDirectoryId: string | null;
    expectedContextDirectoryId: string | null;
    now: number;
  }): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const run = this.findRun(input.runId);
      if (!run || run.workspaceId !== input.workspaceId || run.status !== RunStatus.CONSOLIDATING) {
        throw new Error("Dreaming run is not ready to publish");
      }
      const runIds = input.runIds ?? [input.runId];
      if (
        runIds.length < 1 ||
        !runIds.includes(input.runId) ||
        new Set(runIds).size !== runIds.length
      )
        throw new Error("Invalid Dreaming batch");
      for (const id of runIds) {
        const item = this.findRun(id);
        if (
          !item ||
          item.workspaceId !== input.workspaceId ||
          item.status !== RunStatus.CONSOLIDATING
        )
          throw new Error("Dreaming batch is not ready to publish");
      }
      if ((this.findWiki(input.workspaceId)?.directoryId ?? null) !== input.expectedDirectoryId) {
        throw new Error("Dreaming Wiki changed");
      }
      if (
        (this.findContext(input.workspaceId)?.directoryId ?? null) !==
        input.expectedContextDirectoryId
      ) {
        throw new Error("Dreaming context changed");
      }
      const seen = new Set<string>();
      for (const reference of input.references ?? []) {
        const row = this.database
          .prepare(
            "SELECT revision FROM memories WHERE id = ? AND workspace_id = ? AND scope = 'workspace'",
          )
          .get(reference.memoryId, input.workspaceId);
        if (!row) throw new Error("Dreaming referenced memory missing");
        if (
          row.revision !== reference.revision &&
          !this.findRevision(reference.memoryId, reference.revision)
        ) {
          throw new Error("Dreaming referenced revision not found");
        }
      }
      for (const change of input.changes) {
        if (seen.has(change.memoryId)) throw new Error("Duplicate memory change");
        seen.add(change.memoryId);
        this.applyWorkspaceMemoryChange({
          workspaceId: input.workspaceId,
          change,
          defaultSessionId: run.sessionId,
          now: input.now,
        });
      }
      this.saveWiki({
        workspaceId: input.workspaceId,
        directoryId: input.directoryId,
        updatedAt: input.now,
      });
      this.saveContext({
        workspaceId: input.workspaceId,
        directoryId: input.contextDirectoryId,
        now: input.now,
      });
      if (input.provisionalIds?.length) {
        this.deleteProvisionalMemories(input.workspaceId, input.provisionalIds);
      }
      for (const id of runIds) {
        this.database
          .prepare(
            "UPDATE dreaming_runs SET status = ?, candidates_json = NULL, updated_at = ? WHERE run_id = ?",
          )
          .run(RunStatus.COMPLETED, input.now, id);
      }
      this.database.exec("COMMIT");
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
