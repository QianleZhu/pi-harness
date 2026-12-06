import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { appendFile, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@pi-harness/agent-runtime";
import { isPathWithin } from "@pi-harness/policy";
import { isPlainObject } from "es-toolkit";

const SAFE_SEGMENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

export const SchedulerSegmentEntryKind = {
  MESSAGE: "message",
  NOTICE: "notice",
} as const;
export type SchedulerSegmentEntryKind =
  (typeof SchedulerSegmentEntryKind)[keyof typeof SchedulerSegmentEntryKind];

export interface SchedulerSegmentNoticeEntry {
  id: string;
  imMessageId?: string;
  kind: typeof SchedulerSegmentEntryKind.NOTICE;
  source: string;
  summary: string;
  taskId?: string;
  text: string;
  timestamp: number;
}

export interface SchedulerSegmentMessageEntry {
  id: string;
  kind: typeof SchedulerSegmentEntryKind.MESSAGE;
  message: AgentMessage;
  seq: number;
  timestamp: number;
}

export type SchedulerSegmentEntry = SchedulerSegmentNoticeEntry | SchedulerSegmentMessageEntry;

export interface AppendSchedulerNoticeInput {
  id?: string;
  imMessageId?: string;
  source: string;
  summary: string;
  taskId?: string;
  text: string;
  timestamp?: number;
}

function isEnoent(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isAgentMessageLike(value: unknown): value is AgentMessage {
  if (!isPlainObject(value) || typeof value.timestamp !== "number") return false;
  if (value.role === "user") {
    return typeof value.content === "string" || Array.isArray(value.content);
  }
  if (value.role === "assistant") {
    return Array.isArray(value.content);
  }
  return (
    value.role === "toolResult" &&
    typeof value.toolCallId === "string" &&
    typeof value.toolName === "string" &&
    Array.isArray(value.content) &&
    typeof value.isError === "boolean"
  );
}

function parseSegmentEntry(value: unknown): SchedulerSegmentEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== "string" || typeof value.timestamp !== "number") return null;
  if (value.kind === SchedulerSegmentEntryKind.NOTICE) {
    if (
      typeof value.source !== "string" ||
      typeof value.summary !== "string" ||
      typeof value.text !== "string"
    ) {
      return null;
    }
    return {
      id: value.id,
      ...(typeof value.imMessageId === "string" ? { imMessageId: value.imMessageId } : {}),
      kind: SchedulerSegmentEntryKind.NOTICE,
      source: value.source,
      summary: value.summary,
      ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
      text: value.text,
      timestamp: value.timestamp,
    };
  }
  if (value.kind === SchedulerSegmentEntryKind.MESSAGE) {
    if (typeof value.seq !== "number" || !isAgentMessageLike(value.message)) {
      return null;
    }
    return {
      id: value.id,
      kind: SchedulerSegmentEntryKind.MESSAGE,
      message: value.message,
      seq: value.seq,
      timestamp: value.timestamp,
    };
  }
  return null;
}

/**
 * 调度 Agent 分段上下文存储（<schedulerRoot>/segments/<segmentId>.jsonl）：
 * - 按 segmentId 串行加锁追加，防止 Task Worker 静默 notice 与调度 Agent 并发写入冲突；
 * - Task Worker 汇报完任务结果后仅调用 appendNotice() 静默写入，绝不碰调度 Agent 运行中内存数组、也不唤醒调度模型。
 */
export class SchedulerSegmentStore {
  private readonly segmentsDir: string;
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  public constructor(schedulerRoot: string) {
    this.segmentsDir = join(resolve(schedulerRoot), "segments");
  }

  public async initialize(): Promise<void> {
    await mkdir(this.segmentsDir, { recursive: true });
  }

  public async appendNotice(
    segmentId: string,
    input: AppendSchedulerNoticeInput,
  ): Promise<SchedulerSegmentNoticeEntry> {
    const entry: SchedulerSegmentNoticeEntry = {
      id: input.id ?? randomUUID(),
      ...(input.imMessageId === undefined ? {} : { imMessageId: input.imMessageId }),
      kind: SchedulerSegmentEntryKind.NOTICE,
      source: input.source,
      summary: input.summary,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      text: input.text,
      timestamp: input.timestamp ?? Date.now(),
    };
    await this.appendEntries(segmentId, [entry]);
    return entry;
  }

  public async appendMessages(
    segmentId: string,
    entries: readonly SchedulerSegmentMessageEntry[],
  ): Promise<void> {
    if (entries.length === 0) return;
    await this.appendEntries(segmentId, entries);
  }

  public async loadEntries(segmentId: string): Promise<readonly SchedulerSegmentEntry[]> {
    const filePath = this.resolveSegmentFilePath(segmentId);
    const stat = await this.assertSafeFile(filePath, true);
    if (stat === null) return [];

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      throw error;
    }

    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const entries: SchedulerSegmentEntry[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line === undefined) continue;
      let parsed: unknown;
      let entry: SchedulerSegmentEntry | null = null;
      try {
        parsed = JSON.parse(line);
        entry = parseSegmentEntry(parsed);
      } catch {
        entry = null;
      }
      if (entry === null) {
        if (index === lines.length - 1) {
          break;
        }
        throw new Error(`Corrupted scheduler segment entry at line ${index + 1}`);
      }
      entries.push(entry);
    }
    return entries;
  }

  private async appendEntries(
    segmentId: string,
    entries: readonly SchedulerSegmentEntry[],
  ): Promise<void> {
    const filePath = this.resolveSegmentFilePath(segmentId);
    await this.withWriteLock(segmentId, async () => {
      await mkdir(this.segmentsDir, { recursive: true });
      await this.assertSafeFile(filePath, true);
      const payload = entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
      await appendFile(filePath, payload, { encoding: "utf8" });
    });
  }

  private resolveSegmentFilePath(segmentId: string): string {
    if (!SAFE_SEGMENT_ID_PATTERN.test(segmentId)) {
      throw new Error("Invalid scheduler segmentId");
    }
    const filePath = resolve(this.segmentsDir, `${segmentId}.jsonl`);
    if (!isPathWithin(this.segmentsDir, filePath)) {
      throw new Error("Scheduler segment path escapes root");
    }
    return filePath;
  }

  private async assertSafeFile(filePath: string, allowMissing: boolean): Promise<Stats | null> {
    let realDir: string;
    try {
      const dirStat = await lstat(this.segmentsDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new Error("Invalid scheduler segments directory");
      }
      realDir = await realpath(this.segmentsDir);
    } catch (error: unknown) {
      if (isEnoent(error) && allowMissing) return null;
      throw error;
    }

    let fileStat: Stats;
    try {
      fileStat = await lstat(filePath);
    } catch (error: unknown) {
      if (isEnoent(error) && allowMissing) return null;
      throw error;
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error("Scheduler segment file must be a regular file");
    }
    const realFile = await realpath(filePath);
    if (!isPathWithin(realDir, realFile)) {
      throw new Error("Scheduler segment realpath escapes root");
    }
    return fileStat;
  }

  private withWriteLock<T>(segmentId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.writeLocks.get(segmentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.writeLocks.set(segmentId, next);
    void next.finally(() => {
      if (this.writeLocks.get(segmentId) === next) {
        this.writeLocks.delete(segmentId);
      }
    });
    return next;
  }
}
