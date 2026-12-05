import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type DispatchDeliveryMode,
  DispatchPriority,
  DispatchQueueStatus,
  type DispatchSource,
  isDispatchDeliveryMode,
  isDispatchPriority,
  isDispatchQueueStatus,
  isDispatchSource,
} from "../schemas/board-task.js";
import {
  type DatabaseRow,
  readInteger,
  readNullableString,
  readString,
  readStringArrayJson,
} from "./sqlite-row.js";

export interface DispatchQueueRecord {
  createdAt: number;
  deliveryMode: DispatchDeliveryMode;
  dispatchedRunId: string | null;
  handbackCount: number;
  id: string;
  originImMessageId: string | null;
  pauseReason: string | null;
  payloadJson: string;
  position: number;
  priority: DispatchPriority;
  rejectedSessionIds: readonly string[];
  sessionId: string;
  source: DispatchSource;
  status: DispatchQueueStatus;
  taskId: string;
  updatedAt: number;
}

export interface CreateDispatchQueueRecord {
  createdAt: number;
  deliveryMode: DispatchDeliveryMode;
  dispatchedRunId?: string | null;
  handbackCount?: number;
  id: string;
  originImMessageId?: string | null;
  pauseReason?: string | null;
  payloadJson: string;
  position?: number;
  priority?: DispatchPriority;
  rejectedSessionIds?: readonly string[];
  sessionId: string;
  source: DispatchSource;
  status?: DispatchQueueStatus;
  taskId: string;
}

export interface UpdateDispatchQueueRecord {
  deliveryMode?: DispatchDeliveryMode;
  dispatchedRunId?: string | null;
  handbackCount?: number;
  pauseReason?: string | null;
  payloadJson?: string;
  position?: number;
  priority?: DispatchPriority;
  rejectedSessionIds?: readonly string[];
  status?: DispatchQueueStatus;
  updatedAt: number;
}

export interface DispatchQueueListFilter {
  sessionId?: string;
  statuses?: readonly DispatchQueueStatus[];
  taskId?: string;
}

export interface DispatchQueueRepository {
  cancel(itemId: string, updatedAt: number): boolean;
  cancelPendingBySession(sessionId: string, updatedAt: number): number;
  countPendingBySessionIds(sessionIds: readonly string[]): ReadonlyMap<string, number>;
  delete(itemId: string): boolean;
  enqueue(record: CreateDispatchQueueRecord): DispatchQueueRecord;
  find(itemId: string): DispatchQueueRecord | null;
  list(filter?: DispatchQueueListFilter): readonly DispatchQueueRecord[];
  listBySessionIds(
    sessionIds: readonly string[],
    statuses?: readonly DispatchQueueStatus[],
  ): readonly DispatchQueueRecord[];
  pauseAllQueued(pauseReason: string, updatedAt: number): number;
  pauseBySession(sessionId: string, pauseReason: string, updatedAt: number): number;
  promoteToFront(
    itemId: string,
    priority: DispatchPriority,
    updatedAt: number,
  ): DispatchQueueRecord | null;
  resumePausedByReason(pauseReason: string, updatedAt: number): number;
  update(itemId: string, input: UpdateDispatchQueueRecord): DispatchQueueRecord | null;
}

function mapDispatchQueueItem(row: DatabaseRow): DispatchQueueRecord {
  const source = readString(row, "source");
  if (!isDispatchSource(source)) throw new Error("Invalid database value for source");
  const deliveryMode = readString(row, "delivery_mode");
  if (!isDispatchDeliveryMode(deliveryMode)) {
    throw new Error("Invalid database value for delivery_mode");
  }
  const priority = readString(row, "priority");
  if (!isDispatchPriority(priority)) throw new Error("Invalid database value for priority");
  const status = readString(row, "status");
  if (!isDispatchQueueStatus(status)) throw new Error("Invalid database value for status");

  return {
    createdAt: readInteger(row, "created_at"),
    deliveryMode,
    dispatchedRunId: readNullableString(row, "dispatched_run_id"),
    handbackCount: readInteger(row, "handback_count"),
    id: readString(row, "id"),
    originImMessageId: readNullableString(row, "origin_im_message_id"),
    pauseReason: readNullableString(row, "pause_reason"),
    payloadJson: readString(row, "payload_json"),
    position: readInteger(row, "position"),
    priority,
    rejectedSessionIds: readStringArrayJson(row, "rejected_session_ids_json"),
    sessionId: readString(row, "session_id"),
    source,
    status,
    taskId: readString(row, "task_id"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

export class SqliteDispatchQueueRepository implements DispatchQueueRepository {
  public constructor(private readonly database: DatabaseSync) {}

  public cancel(itemId: string, updatedAt: number): boolean {
    return (
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET status = ?, pause_reason = NULL, updated_at = ?
           WHERE id = ? AND status IN (?, ?)`,
        )
        .run(
          DispatchQueueStatus.CANCELLED,
          updatedAt,
          itemId,
          DispatchQueueStatus.QUEUED,
          DispatchQueueStatus.PAUSED,
        ).changes > 0
    );
  }

  public cancelPendingBySession(sessionId: string, updatedAt: number): number {
    return Number(
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET status = ?, pause_reason = NULL, updated_at = ?
           WHERE session_id = ? AND status IN (?, ?)`,
        )
        .run(
          DispatchQueueStatus.CANCELLED,
          updatedAt,
          sessionId,
          DispatchQueueStatus.QUEUED,
          DispatchQueueStatus.PAUSED,
        ).changes,
    );
  }

  public countPendingBySessionIds(sessionIds: readonly string[]): ReadonlyMap<string, number> {
    if (sessionIds.length === 0) return new Map();
    const placeholders = sessionIds.map(() => "?").join(", ");
    const rows = this.database
      .prepare(
        `SELECT session_id, COUNT(*) AS pending_count
         FROM session_dispatch_queue
         WHERE session_id IN (${placeholders}) AND status IN (?, ?)
         GROUP BY session_id`,
      )
      .all(...sessionIds, DispatchQueueStatus.QUEUED, DispatchQueueStatus.PAUSED) as DatabaseRow[];
    return new Map(
      rows.map((row) => [readString(row, "session_id"), readInteger(row, "pending_count")]),
    );
  }

  public delete(itemId: string): boolean {
    return (
      this.database.prepare("DELETE FROM session_dispatch_queue WHERE id = ?").run(itemId).changes >
      0
    );
  }

  public enqueue(record: CreateDispatchQueueRecord): DispatchQueueRecord {
    const position =
      record.position ??
      readInteger(
        this.database
          .prepare(
            `SELECT COALESCE(MAX(position), -1) + 1 AS next_position
             FROM session_dispatch_queue
             WHERE session_id = ? AND status IN (?, ?)`,
          )
          .get(
            record.sessionId,
            DispatchQueueStatus.QUEUED,
            DispatchQueueStatus.PAUSED,
          ) as DatabaseRow,
        "next_position",
      );

    this.database
      .prepare(
        `INSERT INTO session_dispatch_queue (
           id, task_id, session_id, source, delivery_mode, priority, status, position,
           payload_json, origin_im_message_id, rejected_session_ids_json, handback_count,
           dispatched_run_id, pause_reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.taskId,
        record.sessionId,
        record.source,
        record.deliveryMode,
        record.priority ?? DispatchPriority.NORMAL,
        record.status ?? DispatchQueueStatus.QUEUED,
        position,
        record.payloadJson,
        record.originImMessageId ?? null,
        JSON.stringify(record.rejectedSessionIds ?? []),
        record.handbackCount ?? 0,
        record.dispatchedRunId ?? null,
        record.pauseReason ?? null,
        record.createdAt,
        record.createdAt,
      );
    const created = this.find(record.id);
    if (!created) throw new Error("Created dispatch queue item could not be read");
    return created;
  }

  public find(itemId: string): DispatchQueueRecord | null {
    const row = this.database
      .prepare("SELECT * FROM session_dispatch_queue WHERE id = ?")
      .get(itemId) as DatabaseRow | undefined;
    return row ? mapDispatchQueueItem(row) : null;
  }

  public list(filter: DispatchQueueListFilter = {}): readonly DispatchQueueRecord[] {
    const conditions: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.sessionId !== undefined) {
      conditions.push("session_id = ?");
      params.push(filter.sessionId);
    }
    if (filter.taskId !== undefined) {
      conditions.push("task_id = ?");
      params.push(filter.taskId);
    }
    if (filter.statuses !== undefined) {
      if (filter.statuses.length === 0) return [];
      conditions.push(`status IN (${filter.statuses.map(() => "?").join(", ")})`);
      params.push(...filter.statuses);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.database
      .prepare(
        `SELECT * FROM session_dispatch_queue
         ${whereClause}
         ORDER BY position ASC, created_at ASC`,
      )
      .all(...params) as DatabaseRow[];
    return rows.map(mapDispatchQueueItem);
  }

  public listBySessionIds(
    sessionIds: readonly string[],
    statuses?: readonly DispatchQueueStatus[],
  ): readonly DispatchQueueRecord[] {
    if (sessionIds.length === 0) return [];
    const conditions = [`session_id IN (${sessionIds.map(() => "?").join(", ")})`];
    const params: SQLInputValue[] = [...sessionIds];
    if (statuses !== undefined) {
      if (statuses.length === 0) return [];
      conditions.push(`status IN (${statuses.map(() => "?").join(", ")})`);
      params.push(...statuses);
    }
    const rows = this.database
      .prepare(
        `SELECT * FROM session_dispatch_queue
         WHERE ${conditions.join(" AND ")}
         ORDER BY session_id ASC, position ASC, created_at ASC`,
      )
      .all(...params) as DatabaseRow[];
    return rows.map(mapDispatchQueueItem);
  }

  public pauseAllQueued(pauseReason: string, updatedAt: number): number {
    return Number(
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET status = ?, pause_reason = ?, updated_at = ?
           WHERE status = ?`,
        )
        .run(DispatchQueueStatus.PAUSED, pauseReason, updatedAt, DispatchQueueStatus.QUEUED)
        .changes,
    );
  }

  public pauseBySession(sessionId: string, pauseReason: string, updatedAt: number): number {
    return Number(
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET status = ?, pause_reason = ?, updated_at = ?
           WHERE session_id = ? AND status = ?`,
        )
        .run(
          DispatchQueueStatus.PAUSED,
          pauseReason,
          updatedAt,
          sessionId,
          DispatchQueueStatus.QUEUED,
        ).changes,
    );
  }

  public promoteToFront(
    itemId: string,
    priority: DispatchPriority,
    updatedAt: number,
  ): DispatchQueueRecord | null {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const target = this.find(itemId);
      if (
        !target ||
        (target.status !== DispatchQueueStatus.QUEUED &&
          target.status !== DispatchQueueStatus.PAUSED)
      ) {
        this.database.exec("ROLLBACK");
        return null;
      }
      const siblings = this.database
        .prepare(
          `SELECT id FROM session_dispatch_queue
           WHERE session_id = ? AND id != ? AND status IN (?, ?)
           ORDER BY position ASC, created_at ASC`,
        )
        .all(
          target.sessionId,
          itemId,
          DispatchQueueStatus.QUEUED,
          DispatchQueueStatus.PAUSED,
        ) as DatabaseRow[];

      const updatePosition = this.database.prepare(
        "UPDATE session_dispatch_queue SET position = ? WHERE id = ?",
      );
      for (const [index, sibling] of siblings.entries()) {
        updatePosition.run(index + 1, readString(sibling, "id"));
      }
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET position = 0, priority = ?, status = ?, pause_reason = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(priority, DispatchQueueStatus.QUEUED, updatedAt, itemId);
      this.database.exec("COMMIT");
      return this.find(itemId);
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  public resumePausedByReason(pauseReason: string, updatedAt: number): number {
    return Number(
      this.database
        .prepare(
          `UPDATE session_dispatch_queue
           SET status = ?, pause_reason = NULL, updated_at = ?
           WHERE status = ? AND pause_reason = ?`,
        )
        .run(DispatchQueueStatus.QUEUED, updatedAt, DispatchQueueStatus.PAUSED, pauseReason)
        .changes,
    );
  }

  public update(itemId: string, input: UpdateDispatchQueueRecord): DispatchQueueRecord | null {
    const current = this.find(itemId);
    if (!current) return null;
    this.database
      .prepare(
        `UPDATE session_dispatch_queue SET
           delivery_mode = ?,
           priority = ?,
           status = ?,
           position = ?,
           payload_json = ?,
           rejected_session_ids_json = ?,
           handback_count = ?,
           dispatched_run_id = ?,
           pause_reason = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.deliveryMode ?? current.deliveryMode,
        input.priority ?? current.priority,
        input.status ?? current.status,
        input.position ?? current.position,
        input.payloadJson ?? current.payloadJson,
        JSON.stringify(input.rejectedSessionIds ?? current.rejectedSessionIds),
        input.handbackCount ?? current.handbackCount,
        input.dispatchedRunId === undefined ? current.dispatchedRunId : input.dispatchedRunId,
        input.pauseReason === undefined ? current.pauseReason : input.pauseReason,
        input.updatedAt,
        itemId,
      );
    return this.find(itemId);
  }
}
