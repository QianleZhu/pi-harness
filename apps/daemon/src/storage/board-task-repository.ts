import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { type ApprovalPolicyValue, isApprovalPolicy } from "@pi-harness/policy";
import {
  type BoardTaskStatus,
  isBoardTaskStatus,
  isTaskAttentionKind,
  isWorkspaceIsolationMode,
  type TaskAttentionKind,
  WorkspaceIsolationMode,
} from "../schemas/board-task.js";
import {
  type DatabaseRow,
  escapeSqlLike,
  readBooleanFlag,
  readInteger,
  readNullableInteger,
  readNullableString,
  readString,
} from "./sqlite-row.js";

export interface BoardTaskRecord {
  approvalPolicy: ApprovalPolicyValue | null;
  archivedAt: number | null;
  attentionKind: TaskAttentionKind | null;
  attentionReason: string | null;
  completedAt: number | null;
  createdAt: number;
  id: string;
  isolationMode: WorkspaceIsolationMode;
  isTitleLocked: boolean;
  objective: string;
  primaryWorkspaceId: string | null;
  status: BoardTaskStatus;
  summary: string;
  summaryUpdatedAt: number | null;
  title: string;
  updatedAt: number;
}

export interface CreateBoardTaskRecord {
  approvalPolicy?: ApprovalPolicyValue | null;
  attentionKind?: TaskAttentionKind | null;
  attentionReason?: string | null;
  completedAt?: number | null;
  createdAt: number;
  id: string;
  isolationMode?: WorkspaceIsolationMode;
  isTitleLocked?: boolean;
  objective: string;
  primaryWorkspaceId?: string | null;
  status: BoardTaskStatus;
  summary?: string;
  summaryUpdatedAt?: number | null;
  title: string;
}

export interface UpdateBoardTaskRecord {
  approvalPolicy?: ApprovalPolicyValue | null;
  archivedAt?: number | null;
  attentionKind?: TaskAttentionKind | null;
  attentionReason?: string | null;
  completedAt?: number | null;
  isolationMode?: WorkspaceIsolationMode;
  isTitleLocked?: boolean;
  objective?: string;
  primaryWorkspaceId?: string | null;
  status?: BoardTaskStatus;
  summary?: string;
  summaryUpdatedAt?: number | null;
  title?: string;
  updatedAt: number;
}

export interface BoardTaskListFilter {
  includeArchived?: boolean;
  query?: string;
  status?: BoardTaskStatus;
  workspaceId?: string;
}

export interface BoardTaskRepository {
  create(task: CreateBoardTaskRecord): BoardTaskRecord;
  delete(taskId: string): boolean;
  find(taskId: string): BoardTaskRecord | null;
  findByRunId(runId: string): BoardTaskRecord | null;
  findBySessionId(sessionId: string): BoardTaskRecord | null;
  list(filter?: BoardTaskListFilter): readonly BoardTaskRecord[];
  setArchived(taskId: string, archivedAt: number | null, updatedAt: number): BoardTaskRecord | null;
  update(taskId: string, input: UpdateBoardTaskRecord): BoardTaskRecord | null;
}

function mapBoardTask(row: DatabaseRow): BoardTaskRecord {
  const status = readString(row, "status");
  if (!isBoardTaskStatus(status)) throw new Error("Invalid database value for status");
  const attentionKind = readNullableString(row, "attention_kind");
  if (attentionKind !== null && !isTaskAttentionKind(attentionKind)) {
    throw new Error("Invalid database value for attention_kind");
  }
  const approvalPolicy = readNullableString(row, "approval_policy");
  if (approvalPolicy !== null && !isApprovalPolicy(approvalPolicy)) {
    throw new Error("Invalid database value for approval_policy");
  }
  const isolationMode = readString(row, "isolation_mode");
  if (!isWorkspaceIsolationMode(isolationMode)) {
    throw new Error("Invalid database value for isolation_mode");
  }

  return {
    approvalPolicy,
    archivedAt: readNullableInteger(row, "archived_at"),
    attentionKind,
    attentionReason: readNullableString(row, "attention_reason"),
    completedAt: readNullableInteger(row, "completed_at"),
    createdAt: readInteger(row, "created_at"),
    id: readString(row, "id"),
    isolationMode,
    isTitleLocked: readBooleanFlag(row, "is_title_locked"),
    objective: readString(row, "objective"),
    primaryWorkspaceId: readNullableString(row, "primary_workspace_id"),
    status,
    summary: readString(row, "summary"),
    summaryUpdatedAt: readNullableInteger(row, "summary_updated_at"),
    title: readString(row, "title"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

export class SqliteBoardTaskRepository implements BoardTaskRepository {
  public constructor(private readonly database: DatabaseSync) {}

  public create(task: CreateBoardTaskRecord): BoardTaskRecord {
    this.database
      .prepare(
        `INSERT INTO board_tasks (
           id, title, is_title_locked, objective, primary_workspace_id,
           status, attention_kind, attention_reason, approval_policy, isolation_mode,
           summary, summary_updated_at, created_at, updated_at, completed_at, archived_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        task.id,
        task.title,
        Number(task.isTitleLocked ?? false),
        task.objective,
        task.primaryWorkspaceId ?? null,
        task.status,
        task.attentionKind ?? null,
        task.attentionReason ?? null,
        task.approvalPolicy ?? null,
        task.isolationMode ?? WorkspaceIsolationMode.AUTO,
        task.summary ?? "",
        task.summaryUpdatedAt ?? null,
        task.createdAt,
        task.createdAt,
        task.completedAt ?? null,
      );
    const created = this.find(task.id);
    if (!created) throw new Error("Created board task could not be read");
    return created;
  }

  public delete(taskId: string): boolean {
    return this.database.prepare("DELETE FROM board_tasks WHERE id = ?").run(taskId).changes > 0;
  }

  public find(taskId: string): BoardTaskRecord | null {
    const row = this.database.prepare("SELECT * FROM board_tasks WHERE id = ?").get(taskId) as
      | DatabaseRow
      | undefined;
    return row ? mapBoardTask(row) : null;
  }

  public findByRunId(runId: string): BoardTaskRecord | null {
    const row = this.database
      .prepare(
        `SELECT board_tasks.*
         FROM board_tasks
         INNER JOIN task_sessions ON task_sessions.task_id = board_tasks.id
         WHERE task_sessions.latest_run_id = ?
         LIMIT 1`,
      )
      .get(runId) as DatabaseRow | undefined;
    return row ? mapBoardTask(row) : null;
  }

  public findBySessionId(sessionId: string): BoardTaskRecord | null {
    const row = this.database
      .prepare(
        `SELECT board_tasks.*
         FROM board_tasks
         INNER JOIN task_sessions ON task_sessions.task_id = board_tasks.id
         WHERE task_sessions.session_id = ?`,
      )
      .get(sessionId) as DatabaseRow | undefined;
    return row ? mapBoardTask(row) : null;
  }

  public list(filter: BoardTaskListFilter = {}): readonly BoardTaskRecord[] {
    // 软移除 workspace 时，过滤只归属已移除 workspace 的任务；跨仓库任务只要仍有可用会话即保留。
    const conditions: string[] = [
      `(
        EXISTS (
          SELECT 1
          FROM task_sessions ts
          INNER JOIN sessions s ON s.id = ts.session_id
          INNER JOIN workspaces w ON w.id = s.workspace_id
          WHERE ts.task_id = board_tasks.id AND w.removed_at IS NULL
        )
        OR (
          NOT EXISTS (
            SELECT 1 FROM task_sessions ts WHERE ts.task_id = board_tasks.id
          )
          AND (
            board_tasks.primary_workspace_id IS NULL
            OR EXISTS (
              SELECT 1
              FROM workspaces w
              WHERE w.id = board_tasks.primary_workspace_id AND w.removed_at IS NULL
            )
          )
        )
      )`,
    ];
    const params: SQLInputValue[] = [];

    if (!filter.includeArchived) {
      conditions.push("board_tasks.archived_at IS NULL");
    }
    if (filter.status !== undefined) {
      conditions.push("board_tasks.status = ?");
      params.push(filter.status);
    }
    if (filter.workspaceId !== undefined) {
      conditions.push(
        `(
          board_tasks.primary_workspace_id = ?
          OR EXISTS (
            SELECT 1
            FROM task_sessions ts
            INNER JOIN sessions s ON s.id = ts.session_id
            INNER JOIN workspaces w ON w.id = s.workspace_id
            WHERE ts.task_id = board_tasks.id AND s.workspace_id = ? AND w.removed_at IS NULL
          )
        )`,
      );
      params.push(filter.workspaceId, filter.workspaceId);
    }
    const query = filter.query?.trim();
    if (query) {
      const pattern = `%${escapeSqlLike(query.toLocaleLowerCase())}%`;
      conditions.push(
        `(lower(board_tasks.title) LIKE ? ESCAPE '\\' OR lower(board_tasks.objective) LIKE ? ESCAPE '\\' OR lower(board_tasks.summary) LIKE ? ESCAPE '\\')`,
      );
      params.push(pattern, pattern, pattern);
    }

    const rows = this.database
      .prepare(
        `SELECT board_tasks.*
         FROM board_tasks
         WHERE ${conditions.join(" AND ")}
         ORDER BY board_tasks.updated_at DESC, board_tasks.created_at DESC`,
      )
      .all(...params) as DatabaseRow[];
    return rows.map(mapBoardTask);
  }

  public setArchived(
    taskId: string,
    archivedAt: number | null,
    updatedAt: number,
  ): BoardTaskRecord | null {
    const changed =
      this.database
        .prepare("UPDATE board_tasks SET archived_at = ?, updated_at = ? WHERE id = ?")
        .run(archivedAt, updatedAt, taskId).changes > 0;
    return changed ? this.find(taskId) : null;
  }

  public update(taskId: string, input: UpdateBoardTaskRecord): BoardTaskRecord | null {
    const current = this.find(taskId);
    if (!current) return null;
    this.database
      .prepare(
        `UPDATE board_tasks SET
           title = ?,
           is_title_locked = ?,
           objective = ?,
           primary_workspace_id = ?,
           status = ?,
           attention_kind = ?,
           attention_reason = ?,
           approval_policy = ?,
           isolation_mode = ?,
           summary = ?,
           summary_updated_at = ?,
           updated_at = ?,
           completed_at = ?,
           archived_at = ?
         WHERE id = ?`,
      )
      .run(
        input.title ?? current.title,
        Number(input.isTitleLocked ?? current.isTitleLocked),
        input.objective ?? current.objective,
        input.primaryWorkspaceId === undefined
          ? current.primaryWorkspaceId
          : input.primaryWorkspaceId,
        input.status ?? current.status,
        input.attentionKind === undefined ? current.attentionKind : input.attentionKind,
        input.attentionReason === undefined ? current.attentionReason : input.attentionReason,
        input.approvalPolicy === undefined ? current.approvalPolicy : input.approvalPolicy,
        input.isolationMode ?? current.isolationMode,
        input.summary ?? current.summary,
        input.summaryUpdatedAt === undefined ? current.summaryUpdatedAt : input.summaryUpdatedAt,
        input.updatedAt,
        input.completedAt === undefined ? current.completedAt : input.completedAt,
        input.archivedAt === undefined ? current.archivedAt : input.archivedAt,
        taskId,
      );
    return this.find(taskId);
  }
}
