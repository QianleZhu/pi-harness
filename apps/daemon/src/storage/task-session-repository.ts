import type { DatabaseSync } from "node:sqlite";
import { Value } from "typebox/value";
import {
  isTaskReportOutcome,
  isTaskSessionExecutionStatus,
  isTaskSessionSummarySource,
  type TaskReportOutcome,
  TaskSessionExecutionStatus,
  TaskSessionSummarySource,
} from "../schemas/board-task.js";
import { type TaskSessionRunResult, TaskSessionRunResultSchema } from "../schemas/task-worker.js";
import {
  type DatabaseRow,
  readBooleanFlag,
  readInteger,
  readNullableInteger,
  readNullableString,
  readNullableStringArrayJson,
  readString,
} from "./sqlite-row.js";

export interface TaskSessionRecord {
  createdAt: number;
  executionStatus: TaskSessionExecutionStatus;
  isReadOnlyHint: boolean;
  isUserPaused: boolean;
  lastReportArtifacts: readonly string[] | null;
  lastReportOutcome: TaskReportOutcome | null;
  lastRunResult: TaskSessionRunResult | null;
  latestRunId: string | null;
  pendingWorkerReview: boolean;
  roleLabel: string | null;
  sessionId: string;
  summary: string;
  summarySource: TaskSessionSummarySource;
  summaryUpdatedAt: number | null;
  taskId: string;
  updatedAt: number;
}

export interface CreateTaskSessionRecord {
  createdAt: number;
  executionStatus?: TaskSessionExecutionStatus;
  isReadOnlyHint?: boolean;
  isUserPaused?: boolean;
  lastReportArtifacts?: readonly string[] | null;
  lastReportOutcome?: TaskReportOutcome | null;
  lastRunResult?: TaskSessionRunResult | null;
  latestRunId?: string | null;
  pendingWorkerReview?: boolean;
  roleLabel?: string | null;
  sessionId: string;
  summary?: string;
  summarySource?: TaskSessionSummarySource;
  summaryUpdatedAt?: number | null;
  taskId: string;
}

export interface UpdateTaskSessionRecord {
  executionStatus?: TaskSessionExecutionStatus;
  isReadOnlyHint?: boolean;
  isUserPaused?: boolean;
  lastReportArtifacts?: readonly string[] | null;
  lastReportOutcome?: TaskReportOutcome | null;
  lastRunResult?: TaskSessionRunResult | null;
  latestRunId?: string | null;
  pendingWorkerReview?: boolean;
  roleLabel?: string | null;
  summary?: string;
  summarySource?: TaskSessionSummarySource;
  summaryUpdatedAt?: number | null;
  updatedAt: number;
}

export interface TaskSessionRepository {
  create(record: CreateTaskSessionRecord): TaskSessionRecord;
  deleteBySessionId(sessionId: string): boolean;
  findByRunId(runId: string): TaskSessionRecord | null;
  findBySessionId(sessionId: string): TaskSessionRecord | null;
  listByTaskId(taskId: string): readonly TaskSessionRecord[];
  listByTaskIds(taskIds: readonly string[]): readonly TaskSessionRecord[];
  listByWorkspaceId(workspaceId: string): readonly TaskSessionRecord[];
  update(sessionId: string, input: UpdateTaskSessionRecord): TaskSessionRecord | null;
}

function readLastRunResult(row: DatabaseRow): TaskSessionRunResult | null {
  const raw = readNullableString(row, "last_run_result_json");
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return Value.Check(TaskSessionRunResultSchema, parsed) ? (parsed as TaskSessionRunResult) : null;
}

function mapTaskSession(row: DatabaseRow): TaskSessionRecord {
  const executionStatus = readString(row, "execution_status");
  if (!isTaskSessionExecutionStatus(executionStatus)) {
    throw new Error("Invalid database value for execution_status");
  }
  const lastReportOutcome = readNullableString(row, "last_report_outcome");
  if (lastReportOutcome !== null && !isTaskReportOutcome(lastReportOutcome)) {
    throw new Error("Invalid database value for last_report_outcome");
  }
  const summarySource = readString(row, "summary_source");
  if (!isTaskSessionSummarySource(summarySource)) {
    throw new Error("Invalid database value for summary_source");
  }

  return {
    createdAt: readInteger(row, "created_at"),
    executionStatus,
    isReadOnlyHint: readBooleanFlag(row, "is_read_only_hint"),
    isUserPaused: readBooleanFlag(row, "is_user_paused"),
    lastReportArtifacts: readNullableStringArrayJson(row, "last_report_artifacts_json"),
    lastReportOutcome,
    lastRunResult: readLastRunResult(row),
    latestRunId: readNullableString(row, "latest_run_id"),
    pendingWorkerReview: readBooleanFlag(row, "pending_worker_review"),
    roleLabel: readNullableString(row, "role_label"),
    sessionId: readString(row, "session_id"),
    summary: readString(row, "summary"),
    summarySource,
    summaryUpdatedAt: readNullableInteger(row, "summary_updated_at"),
    taskId: readString(row, "task_id"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

export class SqliteTaskSessionRepository implements TaskSessionRepository {
  public constructor(private readonly database: DatabaseSync) {}

  public create(record: CreateTaskSessionRecord): TaskSessionRecord {
    this.database
      .prepare(
        `INSERT INTO task_sessions (
           task_id, session_id, role_label, is_read_only_hint, is_user_paused,
           latest_run_id, execution_status, last_report_outcome, last_report_artifacts_json,
           last_run_result_json, pending_worker_review,
           summary, summary_source, summary_updated_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.taskId,
        record.sessionId,
        record.roleLabel ?? null,
        Number(record.isReadOnlyHint ?? false),
        Number(record.isUserPaused ?? false),
        record.latestRunId ?? null,
        record.executionStatus ?? TaskSessionExecutionStatus.IDLE,
        record.lastReportOutcome ?? null,
        record.lastReportArtifacts == null ? null : JSON.stringify(record.lastReportArtifacts),
        record.lastRunResult == null ? null : JSON.stringify(record.lastRunResult),
        Number(record.pendingWorkerReview ?? false),
        record.summary ?? "",
        record.summarySource ?? TaskSessionSummarySource.NONE,
        record.summaryUpdatedAt ?? null,
        record.createdAt,
        record.createdAt,
      );
    const created = this.findBySessionId(record.sessionId);
    if (!created) throw new Error("Created task session could not be read");
    return created;
  }

  public deleteBySessionId(sessionId: string): boolean {
    return (
      this.database.prepare("DELETE FROM task_sessions WHERE session_id = ?").run(sessionId)
        .changes > 0
    );
  }

  public findByRunId(runId: string): TaskSessionRecord | null {
    const row = this.database
      .prepare("SELECT * FROM task_sessions WHERE latest_run_id = ? LIMIT 1")
      .get(runId) as DatabaseRow | undefined;
    return row ? mapTaskSession(row) : null;
  }

  public findBySessionId(sessionId: string): TaskSessionRecord | null {
    const row = this.database
      .prepare("SELECT * FROM task_sessions WHERE session_id = ?")
      .get(sessionId) as DatabaseRow | undefined;
    return row ? mapTaskSession(row) : null;
  }

  public listByTaskId(taskId: string): readonly TaskSessionRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM task_sessions
         WHERE task_id = ?
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(taskId) as DatabaseRow[];
    return rows.map(mapTaskSession);
  }

  public listByTaskIds(taskIds: readonly string[]): readonly TaskSessionRecord[] {
    if (taskIds.length === 0) return [];
    const placeholders = taskIds.map(() => "?").join(", ");
    const rows = this.database
      .prepare(
        `SELECT * FROM task_sessions
         WHERE task_id IN (${placeholders})
         ORDER BY updated_at DESC, created_at DESC`,
      )
      .all(...taskIds) as DatabaseRow[];
    return rows.map(mapTaskSession);
  }

  public listByWorkspaceId(workspaceId: string): readonly TaskSessionRecord[] {
    const rows = this.database
      .prepare(
        `SELECT task_sessions.*
         FROM task_sessions
         INNER JOIN sessions ON sessions.id = task_sessions.session_id
         WHERE sessions.workspace_id = ?
         ORDER BY task_sessions.updated_at DESC, task_sessions.created_at DESC`,
      )
      .all(workspaceId) as DatabaseRow[];
    return rows.map(mapTaskSession);
  }

  public update(sessionId: string, input: UpdateTaskSessionRecord): TaskSessionRecord | null {
    const current = this.findBySessionId(sessionId);
    if (!current) return null;
    const artifacts =
      input.lastReportArtifacts === undefined
        ? current.lastReportArtifacts
        : input.lastReportArtifacts;
    const lastRunResult =
      input.lastRunResult === undefined ? current.lastRunResult : input.lastRunResult;
    this.database
      .prepare(
        `UPDATE task_sessions SET
           role_label = ?,
           is_read_only_hint = ?,
           is_user_paused = ?,
           latest_run_id = ?,
           execution_status = ?,
           last_report_outcome = ?,
           last_report_artifacts_json = ?,
           last_run_result_json = ?,
           pending_worker_review = ?,
           summary = ?,
           summary_source = ?,
           summary_updated_at = ?,
           updated_at = ?
         WHERE session_id = ?`,
      )
      .run(
        input.roleLabel === undefined ? current.roleLabel : input.roleLabel,
        Number(input.isReadOnlyHint ?? current.isReadOnlyHint),
        Number(input.isUserPaused ?? current.isUserPaused),
        input.latestRunId === undefined ? current.latestRunId : input.latestRunId,
        input.executionStatus ?? current.executionStatus,
        input.lastReportOutcome === undefined ? current.lastReportOutcome : input.lastReportOutcome,
        artifacts === null ? null : JSON.stringify(artifacts),
        lastRunResult === null ? null : JSON.stringify(lastRunResult),
        Number(input.pendingWorkerReview ?? current.pendingWorkerReview),
        input.summary ?? current.summary,
        input.summarySource ?? current.summarySource,
        input.summaryUpdatedAt === undefined ? current.summaryUpdatedAt : input.summaryUpdatedAt,
        input.updatedAt,
        sessionId,
      );
    return this.findBySessionId(sessionId);
  }
}
