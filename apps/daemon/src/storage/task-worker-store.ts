import type { Stats } from "node:fs";
import { appendFile, lstat, mkdir, readFile, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@pi-harness/agent-runtime";
import { isPathWithin } from "@pi-harness/policy";
import { isPlainObject } from "es-toolkit";

const SAFE_TASK_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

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

/**
 * Task Worker 独立上下文存储（<schedulerRoot>/workers/<taskId>.jsonl）：
 * - 按 taskId 独立持久化，绝不创建普通 Session，不污染侧边栏普通会话列表；
 * - 空闲时不常驻内存，按需加载、跑完释放。
 */
export class TaskWorkerStore {
  private readonly workersDir: string;
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  public constructor(schedulerRoot: string) {
    this.workersDir = join(resolve(schedulerRoot), "workers");
  }

  public async initialize(): Promise<void> {
    await mkdir(this.workersDir, { recursive: true });
  }

  public async loadMessages(taskId: string): Promise<readonly AgentMessage[]> {
    const filePath = this.resolveWorkerFilePath(taskId);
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
    const messages: AgentMessage[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line === undefined) continue;
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
      if (!isAgentMessageLike(parsed)) {
        if (index === lines.length - 1) break;
        throw new Error(`Corrupted task worker history at line ${index + 1}`);
      }
      messages.push(parsed);
    }
    return messages;
  }

  public async appendMessages(taskId: string, messages: readonly AgentMessage[]): Promise<void> {
    if (messages.length === 0) return;
    const filePath = this.resolveWorkerFilePath(taskId);
    await this.withWriteLock(taskId, async () => {
      await mkdir(this.workersDir, { recursive: true });
      await this.assertSafeFile(filePath, true);
      const payload = messages.map((message) => `${JSON.stringify(message)}\n`).join("");
      await appendFile(filePath, payload, { encoding: "utf8" });
    });
  }

  public async deleteWorkerHistory(taskId: string): Promise<void> {
    if (!SAFE_TASK_ID_PATTERN.test(taskId)) return;
    const filePath = this.resolveWorkerFilePath(taskId);
    await this.withWriteLock(taskId, async () => {
      try {
        await this.assertSafeFile(filePath, true);
        await unlink(filePath);
      } catch (error: unknown) {
        if (isEnoent(error)) return;
        throw error;
      }
    });
  }

  private resolveWorkerFilePath(taskId: string): string {
    if (!SAFE_TASK_ID_PATTERN.test(taskId)) {
      throw new Error("Invalid task worker taskId");
    }
    const filePath = resolve(this.workersDir, `${taskId}.jsonl`);
    if (!isPathWithin(this.workersDir, filePath)) {
      throw new Error("Task worker path escapes root");
    }
    return filePath;
  }

  private async assertSafeFile(filePath: string, allowMissing: boolean): Promise<Stats | null> {
    let realDir: string;
    try {
      const dirStat = await lstat(this.workersDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new Error("Invalid task workers directory");
      }
      realDir = await realpath(this.workersDir);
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
      throw new Error("Task worker file must be a regular file");
    }
    const realFile = await realpath(filePath);
    if (!isPathWithin(realDir, realFile)) {
      throw new Error("Task worker realpath escapes root");
    }
    return fileStat;
  }

  private withWriteLock<T>(taskId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.writeLocks.get(taskId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.writeLocks.set(taskId, next);
    void next.finally(() => {
      if (this.writeLocks.get(taskId) === next) {
        this.writeLocks.delete(taskId);
      }
    });
    return next;
  }
}
