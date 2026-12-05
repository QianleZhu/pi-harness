import type { Stats } from "node:fs";
import { appendFile, lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isPathWithin } from "@pi-harness/policy";
import { Value } from "typebox/value";
import { TaskCenterErrorCode } from "../schemas/board-task.js";
import {
  type SchedulerTraceDaySummary,
  type SchedulerTraceTurn,
  SchedulerTraceTurnSchema,
} from "../schemas/scheduler-trace.js";
import { isValidCalendarDate } from "../utils/scheduler-memory.js";
import {
  sanitizeSchedulerTraceTurn,
  summarizeSchedulerTraceTurns,
} from "../utils/scheduler-trace.js";

export const SchedulerTraceErrorCode = {
  CORRUPTED: TaskCenterErrorCode.SCHEDULER_TRACE_CORRUPTED,
  INVALID_DATE: TaskCenterErrorCode.SCHEDULER_TRACE_INVALID_DATE,
} as const;
export type SchedulerTraceErrorCode =
  (typeof SchedulerTraceErrorCode)[keyof typeof SchedulerTraceErrorCode];

export class SchedulerTraceStoreError extends Error {
  public constructor(
    public readonly code: SchedulerTraceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SchedulerTraceStoreError";
  }
}

export interface SchedulerTraceDayRecord {
  date: string;
  summary: SchedulerTraceDaySummary;
  truncatedTrailingLine: boolean;
  turns: readonly SchedulerTraceTurn[];
}

export type SchedulerTraceTruncatedObserver = (details: {
  date: string;
  lineNumber: number;
}) => void;

function isEnoent(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function createEmptyDayRecord(date: string): SchedulerTraceDayRecord {
  return {
    date,
    summary: {
      completedTurns: 0,
      failedTurns: 0,
      totalDurationMs: 0,
      totalTokens: 0,
      totalTurns: 0,
    },
    truncatedTrailingLine: false,
    turns: [],
  };
}

/**
 * 调度 Agent 独立按日 Trace JSONL 存储：
 * - 路径：<schedulerRoot>/traces/YYYY-MM-DD.jsonl；
 * - 按日串行追加写入，落盘前统一脱敏与裁剪；
 * - 严格校验合法日历日期与真实路径边界，防路径穿越与符号链接逃逸；
 * - 读取时容忍崩溃残缺末行，中间行损坏直接报错。
 */
export class SchedulerTraceStore {
  private readonly tracesDir: string;
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  public constructor(
    schedulerRoot: string,
    private readonly onTruncatedTrailingLine?: SchedulerTraceTruncatedObserver,
  ) {
    this.tracesDir = join(resolve(schedulerRoot), "traces");
  }

  public async initialize(): Promise<void> {
    await mkdir(this.tracesDir, { recursive: true });
  }

  public async appendTurn(turn: SchedulerTraceTurn): Promise<SchedulerTraceTurn> {
    if (!isValidCalendarDate(turn.localDate)) {
      throw new SchedulerTraceStoreError(
        SchedulerTraceErrorCode.INVALID_DATE,
        "Trace 日期必须为合法的 YYYY-MM-DD 格式",
      );
    }
    const sanitized = sanitizeSchedulerTraceTurn(turn);
    if (!Value.Check(SchedulerTraceTurnSchema, sanitized)) {
      throw new Error("Scheduler trace turn payload is invalid");
    }

    const filePath = this.resolveDateFilePath(sanitized.localDate);
    return this.withDateWriteLock(sanitized.localDate, async () => {
      await mkdir(this.tracesDir, { recursive: true });
      await this.assertSafeTraceFile(filePath, true);
      await appendFile(filePath, `${JSON.stringify(sanitized)}\n`, { encoding: "utf8" });
      return sanitized;
    });
  }

  public async listDates(): Promise<readonly string[]> {
    let entries: readonly string[];
    try {
      entries = await readdir(this.tracesDir);
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      throw error;
    }

    let realDir: string;
    try {
      realDir = await realpath(this.tracesDir);
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      throw error;
    }

    const dates: string[] = [];
    for (const fileName of entries) {
      if (!fileName.endsWith(".jsonl")) continue;
      const date = fileName.slice(0, -".jsonl".length);
      if (!isValidCalendarDate(date)) continue;
      const filePath = join(this.tracesDir, fileName);
      try {
        const stat = await lstat(filePath);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const realFile = await realpath(filePath);
        if (!isPathWithin(realDir, realFile)) continue;
        dates.push(date);
      } catch (error: unknown) {
        if (isEnoent(error)) continue;
        throw error;
      }
    }

    dates.sort((left, right) => right.localeCompare(left));
    return dates;
  }

  public async loadByDate(date: string): Promise<SchedulerTraceDayRecord> {
    if (!isValidCalendarDate(date)) {
      throw new SchedulerTraceStoreError(
        SchedulerTraceErrorCode.INVALID_DATE,
        "Trace 日期必须为合法的 YYYY-MM-DD 格式",
      );
    }

    const filePath = this.resolveDateFilePath(date);
    const stat = await this.assertSafeTraceFile(filePath, true);
    if (stat === null) {
      return createEmptyDayRecord(date);
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error: unknown) {
      if (isEnoent(error)) {
        return createEmptyDayRecord(date);
      }
      throw error;
    }

    const rawLines = raw.split(/\r?\n/);
    const nonEmptyLines: Array<{ content: string; lineNumber: number }> = [];
    for (let index = 0; index < rawLines.length; index += 1) {
      const content = rawLines[index]?.trim() ?? "";
      if (content.length > 0) {
        nonEmptyLines.push({ content, lineNumber: index + 1 });
      }
    }

    const turns: SchedulerTraceTurn[] = [];
    let truncatedTrailingLine = false;

    for (let index = 0; index < nonEmptyLines.length; index += 1) {
      const entry = nonEmptyLines[index];
      if (entry === undefined) continue;
      const isLastLine = index === nonEmptyLines.length - 1;
      const parsed = this.parseTurnLine(entry.content, date);
      if (parsed === null) {
        if (isLastLine) {
          truncatedTrailingLine = true;
          this.onTruncatedTrailingLine?.({ date, lineNumber: entry.lineNumber });
          break;
        }
        throw new SchedulerTraceStoreError(
          SchedulerTraceErrorCode.CORRUPTED,
          `日期 ${date} 的 Trace 第 ${entry.lineNumber} 行数据已损坏`,
        );
      }
      turns.push(parsed);
    }

    turns.sort((left, right) => left.startedAt - right.startedAt);
    return {
      date,
      summary: summarizeSchedulerTraceTurns(turns),
      truncatedTrailingLine,
      turns,
    };
  }

  private parseTurnLine(line: string, expectedDate: string): SchedulerTraceTurn | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return null;
    }
    if (!Value.Check(SchedulerTraceTurnSchema, parsed)) {
      return null;
    }
    const turn = parsed as SchedulerTraceTurn;
    if (turn.localDate !== expectedDate) {
      return null;
    }
    return turn;
  }

  private resolveDateFilePath(date: string): string {
    const filePath = resolve(this.tracesDir, `${date}.jsonl`);
    if (!isPathWithin(this.tracesDir, filePath)) {
      throw new SchedulerTraceStoreError(
        SchedulerTraceErrorCode.INVALID_DATE,
        "Trace 日期路径越界",
      );
    }
    return filePath;
  }

  private async assertSafeTraceFile(
    filePath: string,
    allowMissing: boolean,
  ): Promise<Stats | null> {
    let realDir: string;
    try {
      const dirStat = await lstat(this.tracesDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new SchedulerTraceStoreError(SchedulerTraceErrorCode.INVALID_DATE, "Trace 目录非法");
      }
      realDir = await realpath(this.tracesDir);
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
      throw new SchedulerTraceStoreError(
        SchedulerTraceErrorCode.INVALID_DATE,
        "Trace 文件路径不允许符号链接或目录",
      );
    }

    const realFile = await realpath(filePath);
    if (!isPathWithin(realDir, realFile)) {
      throw new SchedulerTraceStoreError(
        SchedulerTraceErrorCode.INVALID_DATE,
        "Trace 文件真实路径越界",
      );
    }
    return fileStat;
  }

  private withDateWriteLock<T>(date: string, task: () => Promise<T>): Promise<T> {
    const previous = this.writeLocks.get(date) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.writeLocks.set(date, next);
    void next.finally(() => {
      if (this.writeLocks.get(date) === next) {
        this.writeLocks.delete(date);
      }
    });
    return next;
  }
}
