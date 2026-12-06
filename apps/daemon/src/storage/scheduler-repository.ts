import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isPlainObject } from "es-toolkit";
import {
  isSchedulerCardKind,
  isSchedulerCardStatus,
  isSchedulerMessageRole,
  type SchedulerCardKind,
  SchedulerCardStatus,
  type SchedulerMessageRole,
} from "../schemas/board-task.js";
import {
  isSchedulerInboxKind,
  isSchedulerInboxStatus,
  SchedulerInboxKind,
  SchedulerInboxStatus,
} from "../schemas/task-worker.js";
import { formatLocalDate } from "../utils/scheduler-trace.js";
import {
  type DatabaseRow,
  readInteger,
  readNullableString,
  readString,
  readStringArrayJson,
} from "./sqlite-row.js";

export interface SchedulerMessageRecord {
  cardKind: SchedulerCardKind | null;
  cardPayload: Record<string, unknown> | null;
  cardRefId: string | null;
  cardStatus: SchedulerCardStatus | null;
  createdAt: number;
  id: string;
  localDate: string;
  mentionedTaskIds: readonly string[];
  replyToMessageId: string | null;
  role: SchedulerMessageRole;
  segmentId: string;
  seq: number;
  text: string;
  traceTurnId: string | null;
  updatedAt: number;
}

export interface AppendSchedulerMessageInput {
  cardKind?: SchedulerCardKind | null;
  cardPayload?: Record<string, unknown> | null;
  cardRefId?: string | null;
  cardStatus?: SchedulerCardStatus | null;
  createdAt?: number;
  /** 若提供，在同一 IMMEDIATE 事务中将同 cardKind + cardRefId 的既有 active 卡片置为 expired。 */
  expireActiveCard?: {
    cardKind: SchedulerCardKind;
    cardRefId: string;
  };
  id?: string;
  localDate?: string;
  mentionedTaskIds?: readonly string[];
  replyToMessageId?: string | null;
  role: SchedulerMessageRole;
  segmentId?: string;
  text: string;
  traceTurnId?: string | null;
}

export interface AppendSchedulerMessageResult {
  expiredMessages: readonly SchedulerMessageRecord[];
  message: SchedulerMessageRecord;
}

export interface SchedulerMessagePage {
  hasMore: boolean;
  messages: readonly SchedulerMessageRecord[];
  oldestSeq: number | null;
}

export interface SchedulerInboxRecord {
  createdAt: number;
  id: string;
  imMessageId: string | null;
  kind: SchedulerInboxKind;
  payload: Record<string, unknown>;
  sessionId: string | null;
  status: SchedulerInboxStatus;
  taskId: string | null;
  traceTurnId: string | null;
  updatedAt: number;
}

export interface EnqueueSchedulerInboxInput {
  createdAt?: number;
  id?: string;
  imMessageId?: string | null;
  kind: SchedulerInboxKind;
  payload: Record<string, unknown>;
  sessionId?: string | null;
  taskId?: string | null;
}

export interface SchedulerContextStateRecord {
  activeSegmentId: string;
  compactedBeforeSeq: number;
  maskedBeforeSeq: number;
  rollingSummary: string;
  updatedAt: number;
}

export interface UpdateSchedulerContextStateInput {
  compactedBeforeSeq?: number;
  maskedBeforeSeq?: number;
  rollingSummary?: string;
  updatedAt: number;
}

export interface SchedulerRepository {
  appendMessage(input: AppendSchedulerMessageInput): AppendSchedulerMessageResult;
  claimPendingUserMessages(limit: number, updatedAt: number): readonly SchedulerInboxRecord[];
  enqueueInbox(input: EnqueueSchedulerInboxInput): SchedulerInboxRecord;
  findMessageById(id: string): SchedulerMessageRecord | null;
  getContextState(): SchedulerContextStateRecord;
  getLatestSeq(): number;
  listMessages(options?: { beforeSeq?: number; limit?: number }): SchedulerMessagePage;
  listPendingInbox(kind?: SchedulerInboxKind): readonly SchedulerInboxRecord[];
  markInboxProcessed(
    ids: readonly string[],
    status: typeof SchedulerInboxStatus.DONE | typeof SchedulerInboxStatus.FAILED,
    updatedAt: number,
    traceTurnId?: string | null,
  ): number;
  recoverProcessingInboxOnStartup(updatedAt: number): number;
  runInImmediateTransaction<T>(fn: () => T): T;
  splitContextSegment(newSegmentId: string, updatedAt: number): SchedulerContextStateRecord;
  updateCardStatusById(
    messageId: string,
    status: SchedulerCardStatus,
    updatedAt: number,
    patchPayload?: Record<string, unknown>,
  ): SchedulerMessageRecord | null;
  updateCardStatusByRef(
    cardKind: SchedulerCardKind,
    cardRefId: string,
    status: SchedulerCardStatus,
    updatedAt: number,
    patchPayload?: Record<string, unknown>,
  ): readonly SchedulerMessageRecord[];
  updateContextState(input: UpdateSchedulerContextStateInput): SchedulerContextStateRecord;
}

const DEFAULT_MESSAGE_PAGE_LIMIT = 50;
const MAX_MESSAGE_PAGE_LIMIT = 200;

function readNullableJsonRecord(row: DatabaseRow, key: string): Record<string, unknown> | null {
  const raw = readNullableString(row, key);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid JSON object column ${key}`);
  }
  return parsed;
}

function readJsonRecord(row: DatabaseRow, key: string): Record<string, unknown> {
  const raw = readString(row, key);
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid JSON object column ${key}`);
  }
  return parsed;
}

function mapSchedulerMessage(row: DatabaseRow): SchedulerMessageRecord {
  const role = readString(row, "role");
  if (!isSchedulerMessageRole(role)) {
    throw new Error("Invalid database value for scheduler_messages.role");
  }
  const cardKind = readNullableString(row, "card_kind");
  if (cardKind !== null && !isSchedulerCardKind(cardKind)) {
    throw new Error("Invalid database value for scheduler_messages.card_kind");
  }
  const cardStatus = readNullableString(row, "card_status");
  if (cardStatus !== null && !isSchedulerCardStatus(cardStatus)) {
    throw new Error("Invalid database value for scheduler_messages.card_status");
  }
  return {
    cardKind,
    cardPayload: readNullableJsonRecord(row, "card_payload_json"),
    cardRefId: readNullableString(row, "card_ref_id"),
    cardStatus,
    createdAt: readInteger(row, "created_at"),
    id: readString(row, "id"),
    localDate: readString(row, "local_date"),
    mentionedTaskIds: readStringArrayJson(row, "mentioned_task_ids_json"),
    replyToMessageId: readNullableString(row, "reply_to_message_id"),
    role,
    segmentId: readString(row, "segment_id"),
    seq: readInteger(row, "seq"),
    text: readString(row, "text"),
    traceTurnId: readNullableString(row, "trace_turn_id"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

function mapSchedulerInbox(row: DatabaseRow): SchedulerInboxRecord {
  const kind = readString(row, "kind");
  if (!isSchedulerInboxKind(kind)) {
    throw new Error("Invalid database value for scheduler_inbox.kind");
  }
  const status = readString(row, "status");
  if (!isSchedulerInboxStatus(status)) {
    throw new Error("Invalid database value for scheduler_inbox.status");
  }
  return {
    createdAt: readInteger(row, "created_at"),
    id: readString(row, "id"),
    imMessageId: readNullableString(row, "im_message_id"),
    kind,
    payload: readJsonRecord(row, "payload_json"),
    sessionId: readNullableString(row, "session_id"),
    status,
    taskId: readNullableString(row, "task_id"),
    traceTurnId: readNullableString(row, "trace_turn_id"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

function mapContextState(row: DatabaseRow): SchedulerContextStateRecord {
  return {
    activeSegmentId: readString(row, "active_segment_id"),
    compactedBeforeSeq: readInteger(row, "compacted_before_seq"),
    maskedBeforeSeq: readInteger(row, "masked_before_seq"),
    rollingSummary: readString(row, "rolling_summary"),
    updatedAt: readInteger(row, "updated_at"),
  };
}

export class SqliteSchedulerRepository implements SchedulerRepository {
  private transactionDepth = 0;

  public constructor(private readonly database: DatabaseSync) {}

  public runInImmediateTransaction<T>(fn: () => T): T {
    if (this.transactionDepth > 0) {
      return fn();
    }
    this.database.exec("BEGIN IMMEDIATE");
    this.transactionDepth += 1;
    try {
      const result = fn();
      this.database.exec("COMMIT");
      return result;
    } catch (error: unknown) {
      this.database.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth -= 1;
    }
  }

  public getContextState(): SchedulerContextStateRecord {
    const row = this.database.prepare("SELECT * FROM scheduler_context_state WHERE id = 1").get() as
      | DatabaseRow
      | undefined;
    if (!row) {
      throw new Error("Scheduler context state row is missing");
    }
    return mapContextState(row);
  }

  public updateContextState(input: UpdateSchedulerContextStateInput): SchedulerContextStateRecord {
    const current = this.getContextState();
    this.database
      .prepare(
        `UPDATE scheduler_context_state SET
           compacted_before_seq = ?,
           masked_before_seq = ?,
           rolling_summary = ?,
           updated_at = ?
         WHERE id = 1`,
      )
      .run(
        input.compactedBeforeSeq ?? current.compactedBeforeSeq,
        input.maskedBeforeSeq ?? current.maskedBeforeSeq,
        input.rollingSummary ?? current.rollingSummary,
        input.updatedAt,
      );
    return this.getContextState();
  }

  public splitContextSegment(newSegmentId: string, updatedAt: number): SchedulerContextStateRecord {
    this.database
      .prepare(
        `UPDATE scheduler_context_state SET
           active_segment_id = ?,
           compacted_before_seq = 0,
           masked_before_seq = 0,
           rolling_summary = '',
           updated_at = ?
         WHERE id = 1`,
      )
      .run(newSegmentId, updatedAt);
    return this.getContextState();
  }

  public getLatestSeq(): number {
    const row = this.database
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM scheduler_messages")
      .get() as DatabaseRow | undefined;
    return row ? readInteger(row, "max_seq") : 0;
  }

  public findMessageById(id: string): SchedulerMessageRecord | null {
    const row = this.database.prepare("SELECT * FROM scheduler_messages WHERE id = ?").get(id) as
      | DatabaseRow
      | undefined;
    return row ? mapSchedulerMessage(row) : null;
  }

  public appendMessage(input: AppendSchedulerMessageInput): AppendSchedulerMessageResult {
    return this.runInImmediateTransaction(() => {
      const now = input.createdAt ?? Date.now();
      const expiredMessages: SchedulerMessageRecord[] = [];
      if (input.expireActiveCard !== undefined) {
        const expired = this.expireActiveCardsInternal(
          input.expireActiveCard.cardKind,
          input.expireActiveCard.cardRefId,
          now,
        );
        expiredMessages.push(...expired);
      }

      const nextSeq = this.getLatestSeq() + 1;
      const id = input.id ?? randomUUID();
      const segmentId = input.segmentId ?? this.getContextState().activeSegmentId;
      const localDate = input.localDate ?? formatLocalDate(now);
      const mentionedTaskIds = [...new Set(input.mentionedTaskIds ?? [])];

      this.database
        .prepare(
          `INSERT INTO scheduler_messages (
             id, seq, local_date, role, text, reply_to_message_id,
             mentioned_task_ids_json, card_kind, card_status, card_ref_id,
             card_payload_json, trace_turn_id, segment_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          nextSeq,
          localDate,
          input.role,
          input.text,
          input.replyToMessageId ?? null,
          JSON.stringify(mentionedTaskIds),
          input.cardKind ?? null,
          input.cardStatus ?? null,
          input.cardRefId ?? null,
          input.cardPayload == null ? null : JSON.stringify(input.cardPayload),
          input.traceTurnId ?? null,
          segmentId,
          now,
          now,
        );

      const created = this.findMessageById(id);
      if (!created) {
        throw new Error("Created scheduler message could not be read");
      }
      return {
        expiredMessages,
        message: created,
      };
    });
  }

  public listMessages(options: { beforeSeq?: number; limit?: number } = {}): SchedulerMessagePage {
    const rawLimit = options.limit ?? DEFAULT_MESSAGE_PAGE_LIMIT;
    const limit = Math.max(1, Math.min(MAX_MESSAGE_PAGE_LIMIT, Math.trunc(rawLimit)));
    const fetchLimit = limit + 1;
    const rows = (
      options.beforeSeq === undefined
        ? this.database
            .prepare(
              `SELECT * FROM scheduler_messages
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(fetchLimit)
        : this.database
            .prepare(
              `SELECT * FROM scheduler_messages
               WHERE seq < ?
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(options.beforeSeq, fetchLimit)
    ) as DatabaseRow[];

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const messages = slice.map(mapSchedulerMessage).reverse();
    const oldestSeq = messages[0]?.seq ?? null;

    return {
      hasMore,
      messages,
      oldestSeq,
    };
  }

  public updateCardStatusById(
    messageId: string,
    status: SchedulerCardStatus,
    updatedAt: number,
    patchPayload?: Record<string, unknown>,
  ): SchedulerMessageRecord | null {
    return this.runInImmediateTransaction(() => {
      const current = this.findMessageById(messageId);
      if (!current || current.cardKind === null) return null;
      const nextPayload =
        patchPayload === undefined
          ? current.cardPayload
          : { ...(current.cardPayload ?? {}), ...patchPayload };
      this.database
        .prepare(
          `UPDATE scheduler_messages SET
             card_status = ?,
             card_payload_json = ?,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(
          status,
          nextPayload === null ? null : JSON.stringify(nextPayload),
          updatedAt,
          messageId,
        );
      return this.findMessageById(messageId);
    });
  }

  public updateCardStatusByRef(
    cardKind: SchedulerCardKind,
    cardRefId: string,
    status: SchedulerCardStatus,
    updatedAt: number,
    patchPayload?: Record<string, unknown>,
  ): readonly SchedulerMessageRecord[] {
    return this.runInImmediateTransaction(() => {
      const rows = this.database
        .prepare(
          `SELECT * FROM scheduler_messages
           WHERE card_kind = ? AND card_ref_id = ? AND card_status = ?
           ORDER BY seq ASC`,
        )
        .all(cardKind, cardRefId, SchedulerCardStatus.ACTIVE) as DatabaseRow[];
      if (rows.length === 0) return [];

      const updated: SchedulerMessageRecord[] = [];
      for (const row of rows) {
        const current = mapSchedulerMessage(row);
        const nextPayload =
          patchPayload === undefined
            ? current.cardPayload
            : { ...(current.cardPayload ?? {}), ...patchPayload };
        this.database
          .prepare(
            `UPDATE scheduler_messages SET
               card_status = ?,
               card_payload_json = ?,
               updated_at = ?
             WHERE id = ?`,
          )
          .run(
            status,
            nextPayload === null ? null : JSON.stringify(nextPayload),
            updatedAt,
            current.id,
          );
        const reloaded = this.findMessageById(current.id);
        if (reloaded) updated.push(reloaded);
      }
      return updated;
    });
  }

  public enqueueInbox(input: EnqueueSchedulerInboxInput): SchedulerInboxRecord {
    const id = input.id ?? randomUUID();
    const now = input.createdAt ?? Date.now();
    this.database
      .prepare(
        `INSERT INTO scheduler_inbox (
           id, kind, im_message_id, task_id, session_id,
           payload_json, status, trace_turn_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.imMessageId ?? null,
        input.taskId ?? null,
        input.sessionId ?? null,
        JSON.stringify(input.payload),
        SchedulerInboxStatus.PENDING,
        now,
        now,
      );
    const row = this.database.prepare("SELECT * FROM scheduler_inbox WHERE id = ?").get(id) as
      | DatabaseRow
      | undefined;
    if (!row) throw new Error("Created scheduler inbox row could not be read");
    return mapSchedulerInbox(row);
  }

  public listPendingInbox(kind?: SchedulerInboxKind): readonly SchedulerInboxRecord[] {
    const rows = (
      kind === undefined
        ? this.database
            .prepare(
              `SELECT * FROM scheduler_inbox
               WHERE status = ?
               ORDER BY created_at ASC, rowid ASC`,
            )
            .all(SchedulerInboxStatus.PENDING)
        : this.database
            .prepare(
              `SELECT * FROM scheduler_inbox
               WHERE status = ? AND kind = ?
               ORDER BY created_at ASC, rowid ASC`,
            )
            .all(SchedulerInboxStatus.PENDING, kind)
    ) as DatabaseRow[];
    return rows.map(mapSchedulerInbox);
  }

  public claimPendingUserMessages(
    limit: number,
    updatedAt: number,
  ): readonly SchedulerInboxRecord[] {
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
    return this.runInImmediateTransaction(() => {
      const rows = this.database
        .prepare(
          `SELECT * FROM scheduler_inbox
           WHERE status = ? AND kind = ?
           ORDER BY created_at ASC, rowid ASC
           LIMIT ?`,
        )
        .all(
          SchedulerInboxStatus.PENDING,
          SchedulerInboxKind.USER_MESSAGE,
          safeLimit,
        ) as DatabaseRow[];
      if (rows.length === 0) return [];
      const ids = rows.map((row) => readString(row, "id"));
      const placeholders = ids.map(() => "?").join(", ");
      this.database
        .prepare(
          `UPDATE scheduler_inbox SET status = ?, updated_at = ?
           WHERE id IN (${placeholders})`,
        )
        .run(SchedulerInboxStatus.PROCESSING, updatedAt, ...ids);

      const claimed = this.database
        .prepare(
          `SELECT * FROM scheduler_inbox
           WHERE id IN (${placeholders})
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(...ids) as DatabaseRow[];
      return claimed.map(mapSchedulerInbox);
    });
  }

  public markInboxProcessed(
    ids: readonly string[],
    status: typeof SchedulerInboxStatus.DONE | typeof SchedulerInboxStatus.FAILED,
    updatedAt: number,
    traceTurnId?: string | null,
  ): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => "?").join(", ");
    const result = this.database
      .prepare(
        `UPDATE scheduler_inbox SET
           status = ?,
           trace_turn_id = COALESCE(?, trace_turn_id),
           updated_at = ?
         WHERE id IN (${placeholders})`,
      )
      .run(status, traceTurnId ?? null, updatedAt, ...ids);
    return Number(result.changes);
  }

  public recoverProcessingInboxOnStartup(updatedAt: number): number {
    const result = this.database
      .prepare(
        `UPDATE scheduler_inbox SET status = ?, updated_at = ?
         WHERE status = ?`,
      )
      .run(SchedulerInboxStatus.PENDING, updatedAt, SchedulerInboxStatus.PROCESSING);
    return Number(result.changes);
  }

  private expireActiveCardsInternal(
    cardKind: SchedulerCardKind,
    cardRefId: string,
    updatedAt: number,
  ): readonly SchedulerMessageRecord[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM scheduler_messages
         WHERE card_kind = ? AND card_ref_id = ? AND card_status = ?
         ORDER BY seq ASC`,
      )
      .all(cardKind, cardRefId, SchedulerCardStatus.ACTIVE) as DatabaseRow[];
    if (rows.length === 0) return [];
    const expired: SchedulerMessageRecord[] = [];
    for (const row of rows) {
      const id = readString(row, "id");
      this.database
        .prepare(
          `UPDATE scheduler_messages SET card_status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(SchedulerCardStatus.EXPIRED, updatedAt, id);
      const reloaded = this.findMessageById(id);
      if (reloaded) expired.push(reloaded);
    }
    return expired;
  }
}
