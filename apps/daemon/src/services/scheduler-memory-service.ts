import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isPathWithin } from "@pi-harness/policy";
import {
  DEFAULT_SCHEDULER_MEMORY_INDEX_TEMPLATE,
  DEFAULT_SCHEDULER_SOUL_TEMPLATE,
  DEFAULT_SCHEDULER_USER_PROFILE_TEMPLATE,
} from "../prompts/scheduler/memory-templates.js";
import { SchedulerMemoryStatus, TaskCenterErrorCode } from "../schemas/board-task.js";
import {
  computeSchedulerMemoryRevision,
  extractSchedulerMemoryPreview,
  extractSchedulerMemoryTitle,
  extractSchedulerSoulName,
  extractSchedulerSoulSummary,
  isSchedulerSoulInitialized,
  isValidCalendarDate,
  isValidSchedulerMemoryRevision,
  isValidTopicFileName,
  type ParsedSchedulerMemorySource,
  parseSchedulerMemorySourceId,
  reconcileSchedulerMemoryIndex,
  SCHEDULER_MEMORY_INDEX_SOURCE_ID,
  SCHEDULER_SOUL_SOURCE_ID,
  SCHEDULER_USER_PROFILE_SOURCE_ID,
  SchedulerMemoryKind,
} from "../utils/scheduler-memory.js";

export const MAX_SCHEDULER_MEMORY_BYTES = 512 * 1024;
export const MAX_SCHEDULER_TOPIC_MEMORIES = 200;
export const DEFAULT_SCHEDULER_JOURNAL_LIMIT = 20;
export const MAX_SCHEDULER_JOURNAL_LIMIT = 50;

export const SchedulerMemoryErrorCode = {
  CONFLICT: TaskCenterErrorCode.SCHEDULER_MEMORY_CONFLICT,
  INVALID: TaskCenterErrorCode.SCHEDULER_MEMORY_INVALID,
  NOT_FOUND: TaskCenterErrorCode.SCHEDULER_MEMORY_NOT_FOUND,
} as const;
export type SchedulerMemoryErrorCode =
  (typeof SchedulerMemoryErrorCode)[keyof typeof SchedulerMemoryErrorCode];

export class SchedulerMemoryServiceError extends Error {
  public constructor(
    public readonly code: SchedulerMemoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SchedulerMemoryServiceError";
  }
}

export interface SchedulerMemoryDocument {
  content: string;
  isProtected: boolean;
  revision: string;
  sourceId: string;
  updatedAt: number;
}

export interface SchedulerMemorySummaryItem {
  sourceId: string;
  status: SchedulerMemoryStatus;
  summary: string;
  title: string;
}

export interface SchedulerJournalEntrySummary {
  date: string;
  preview: string;
  sourceId: string;
  title: string;
}

export interface SchedulerJournalPage {
  entries: readonly SchedulerJournalEntrySummary[];
  nextBefore?: string;
}

export interface SchedulerMemoryOverview {
  index: {
    revision: string;
    sourceId: string;
  } | null;
  journal: SchedulerJournalPage;
  memories: readonly SchedulerMemorySummaryItem[];
  memoriesTruncated: boolean;
  soul: {
    initialized: boolean;
    name: string | null;
    revision: string | null;
    sourceId: string;
    summary: string;
  };
  userProfile: {
    revision: string;
    sourceId: string;
    summary: string;
  } | null;
}

export interface SchedulerMemoryPromptSnapshot {
  isSoulInitialized: boolean;
  journalDates: readonly string[];
  reconciledIndex: string;
  soulContent: string;
  staleFiles: readonly string[];
  unindexedFiles: readonly string[];
  userProfileContent: string;
}

export interface WriteSchedulerMemoryInput {
  content: string;
  expectedRevision: string | null;
  sourceId: string;
}

export interface DeleteSchedulerMemoryInput {
  expectedRevision: string;
  sourceId: string;
}

export interface SchedulerMemoryOverviewQuery {
  journalBefore?: string;
  journalLimit?: number;
}

function isEnoent(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isEexist(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EEXIST"
  );
}

async function writeIfAbsent(filePath: string, content: string): Promise<boolean> {
  try {
    await writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error: unknown) {
    if (isEexist(error)) return false;
    throw error;
  }
}

/**
 * Pizza 风格调度 Agent 独立长期记忆服务：
 * - 根目录为 config.schedulerRoot（SOUL.md / memory/user-profile.md / memory/_index.md / memory/<topic>.md / memory/journal/YYYY-MM-DD.md）；
 * - 严格路径白名单 + 符号链接/realpath 越界校验 + 512 KiB/200 主题上限；
 * - SHA-256 revision 乐观锁 + 同路径串行写锁 + 临时文件原子 rename；
 * - reconcileIndex() 同时服务于 Prompt 注入与前端「记忆」列表。
 */
export class SchedulerMemoryService {
  private readonly schedulerRoot: string;
  private readonly memoryDir: string;
  private readonly journalDir: string;
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  public constructor(schedulerRoot: string) {
    this.schedulerRoot = resolve(schedulerRoot);
    this.memoryDir = join(this.schedulerRoot, "memory");
    this.journalDir = join(this.memoryDir, "journal");
  }

  /** 首次启动幂等初始化目录与 3 个核心模板文件，绝不覆盖已有内容。 */
  public async initialize(): Promise<{ createdFiles: readonly string[] }> {
    await mkdir(this.schedulerRoot, { recursive: true });
    await mkdir(this.memoryDir, { recursive: true });
    await mkdir(this.journalDir, { recursive: true });

    const createdFiles: string[] = [];
    const seeds: ReadonlyArray<{ content: string; path: string; sourceId: string }> = [
      {
        content: DEFAULT_SCHEDULER_SOUL_TEMPLATE,
        path: join(this.schedulerRoot, "SOUL.md"),
        sourceId: SCHEDULER_SOUL_SOURCE_ID,
      },
      {
        content: DEFAULT_SCHEDULER_USER_PROFILE_TEMPLATE,
        path: join(this.memoryDir, "user-profile.md"),
        sourceId: SCHEDULER_USER_PROFILE_SOURCE_ID,
      },
      {
        content: DEFAULT_SCHEDULER_MEMORY_INDEX_TEMPLATE,
        path: join(this.memoryDir, "_index.md"),
        sourceId: SCHEDULER_MEMORY_INDEX_SOURCE_ID,
      },
    ];
    for (const seed of seeds) {
      if (await writeIfAbsent(seed.path, seed.content)) {
        createdFiles.push(seed.sourceId);
      }
    }
    return { createdFiles };
  }

  public async readFile(sourceId: string): Promise<SchedulerMemoryDocument> {
    const parsed = this.requireSource(sourceId);
    const { canonicalPath } = await this.resolveExistingFilePath(parsed);
    return this.readCanonicalDocument(parsed, canonicalPath);
  }

  public async writeFile(input: WriteSchedulerMemoryInput): Promise<SchedulerMemoryDocument> {
    const parsed = this.requireSource(input.sourceId);
    if (
      typeof input.content !== "string" ||
      Buffer.byteLength(input.content, "utf8") > MAX_SCHEDULER_MEMORY_BYTES
    ) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件内容超过 512 KiB 上限",
      );
    }
    if (
      input.expectedRevision !== null &&
      !isValidSchedulerMemoryRevision(input.expectedRevision)
    ) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "保存记忆文件需要提供有效的 SHA-256 revision（新建请传 null）",
      );
    }

    return this.withWriteLock(parsed.sourceId, async () => {
      const { canonicalRoot, parentCanonicalPath, targetPath } =
        await this.prepareWriteTarget(parsed);
      const existing = await this.readOptionalExisting(parsed, canonicalRoot, targetPath);

      if (input.expectedRevision === null) {
        if (existing !== null) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.CONFLICT,
            "目标记忆文件已存在，请先读取最新版本后再更新",
          );
        }
        if (parsed.kind === SchedulerMemoryKind.TOPIC) {
          const existingTopics = await this.listDiskTopicFiles();
          if (existingTopics.length >= MAX_SCHEDULER_TOPIC_MEMORIES) {
            throw new SchedulerMemoryServiceError(
              SchedulerMemoryErrorCode.INVALID,
              `主题记忆文件数量已达上限（${MAX_SCHEDULER_TOPIC_MEMORIES}）`,
            );
          }
        }
      } else {
        if (existing === null) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.NOT_FOUND,
            "要更新的记忆文件不存在",
          );
        }
        if (existing.revision !== input.expectedRevision) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.CONFLICT,
            "该记忆文件已在其他地方被修改，请重新加载最新版本后再保存",
          );
        }
      }

      const temporaryPath = join(parentCanonicalPath, `.scheduler-mem-${randomUUID()}.tmp`);
      try {
        await writeFile(temporaryPath, input.content, { encoding: "utf8", flag: "wx" });
        // 原子替换前二次复核，防外部并发修改或符号链接替换。
        const latest = await this.readOptionalExisting(parsed, canonicalRoot, targetPath);
        if (input.expectedRevision === null) {
          if (latest !== null) {
            throw new SchedulerMemoryServiceError(
              SchedulerMemoryErrorCode.CONFLICT,
              "目标记忆文件已存在，草稿未保存",
            );
          }
        } else if (latest === null || latest.revision !== input.expectedRevision) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.CONFLICT,
            "该记忆文件在保存过程中发生了变更，请重新加载最新版本",
          );
        }
        await rename(temporaryPath, targetPath);
        const fileStat = await lstat(targetPath);
        return {
          content: input.content,
          isProtected: parsed.isProtected,
          revision: computeSchedulerMemoryRevision(input.content),
          sourceId: parsed.sourceId,
          updatedAt: Math.trunc(fileStat.mtimeMs),
        };
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }

  public async deleteFile(input: DeleteSchedulerMemoryInput): Promise<void> {
    const parsed = this.requireSource(input.sourceId);
    if (parsed.isProtected) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "核心记忆文件（SOUL.md、user-profile.md、_index.md）禁止删除",
      );
    }
    if (!isValidSchedulerMemoryRevision(input.expectedRevision)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "删除记忆文件需要提供有效的 SHA-256 revision",
      );
    }

    await this.withWriteLock(parsed.sourceId, async () => {
      const { canonicalPath } = await this.resolveExistingFilePath(parsed);
      const current = await this.readCanonicalDocument(parsed, canonicalPath);
      if (current.revision !== input.expectedRevision) {
        throw new SchedulerMemoryServiceError(
          SchedulerMemoryErrorCode.CONFLICT,
          "该记忆文件已更新，请重新加载后再删除",
        );
      }
      await unlink(canonicalPath);
    });
  }

  public async getOverview(
    query: SchedulerMemoryOverviewQuery = {},
  ): Promise<SchedulerMemoryOverview> {
    const [soul, userProfile, index, diskTopicFiles, journal] = await Promise.all([
      this.readOptionalDocument(SCHEDULER_SOUL_SOURCE_ID),
      this.readOptionalDocument(SCHEDULER_USER_PROFILE_SOURCE_ID),
      this.readOptionalDocument(SCHEDULER_MEMORY_INDEX_SOURCE_ID),
      this.listDiskTopicFiles(),
      this.listJournals(query.journalBefore, query.journalLimit),
    ]);

    const reconciled = reconcileSchedulerMemoryIndex(index?.content ?? "", diskTopicFiles);
    const diskSet = new Set(diskTopicFiles);
    const allTopicNames = [
      ...new Set([...diskTopicFiles, ...reconciled.indexedEntries.keys()]),
    ].toSorted();
    const memoriesTruncated = allTopicNames.length > MAX_SCHEDULER_TOPIC_MEMORIES;
    const selectedTopicNames = allTopicNames.slice(0, MAX_SCHEDULER_TOPIC_MEMORIES);

    const memories = await Promise.all(
      selectedTopicNames.map(async (fileName): Promise<SchedulerMemorySummaryItem> => {
        const sourceId = `memory/${fileName}`;
        const indexedSummary = reconciled.indexedEntries.get(fileName) ?? "";
        if (!diskSet.has(fileName)) {
          return {
            sourceId,
            status: SchedulerMemoryStatus.STALE,
            summary: indexedSummary,
            title: fileName.replace(/\.md$/, ""),
          };
        }
        try {
          const doc = await this.readFile(sourceId);
          return {
            sourceId,
            status: reconciled.indexedEntries.has(fileName)
              ? SchedulerMemoryStatus.INDEXED
              : SchedulerMemoryStatus.UNINDEXED,
            summary: indexedSummary || extractSchedulerMemoryPreview(doc.content, 140),
            title: extractSchedulerMemoryTitle(doc.content, fileName),
          };
        } catch {
          return {
            sourceId,
            status: SchedulerMemoryStatus.UNAVAILABLE,
            summary: indexedSummary,
            title: fileName.replace(/\.md$/, ""),
          };
        }
      }),
    );

    const soulContent = soul?.content ?? "";
    const soulInitialized = isSchedulerSoulInitialized(soulContent);
    const extractedName = soul ? extractSchedulerSoulName(soulContent) : null;

    return {
      index: index
        ? {
            revision: index.revision,
            sourceId: index.sourceId,
          }
        : null,
      journal,
      memories,
      memoriesTruncated,
      soul: {
        initialized: soulInitialized,
        name: extractedName?.name ?? null,
        revision: soul?.revision ?? null,
        sourceId: SCHEDULER_SOUL_SOURCE_ID,
        summary: soul ? extractSchedulerSoulSummary(soulContent, extractedName) : "",
      },
      userProfile: userProfile
        ? {
            revision: userProfile.revision,
            sourceId: userProfile.sourceId,
            summary: extractSchedulerMemoryPreview(userProfile.content, 220, true),
          }
        : null,
    };
  }

  /**
   * 供调度 Agent 在分段起点 / 启动时装配常驻 System Prompt（严格 Pizza 风格）：
   * 仅加载 SOUL.md、user-profile.md 与经过 reconcileIndex 校验的 _index.md，不预加载主题正文。
   */
  public async loadPromptSnapshot(): Promise<SchedulerMemoryPromptSnapshot> {
    const [soul, userProfile, index, diskTopicFiles, journalDates] = await Promise.all([
      this.readOptionalDocument(SCHEDULER_SOUL_SOURCE_ID),
      this.readOptionalDocument(SCHEDULER_USER_PROFILE_SOURCE_ID),
      this.readOptionalDocument(SCHEDULER_MEMORY_INDEX_SOURCE_ID),
      this.listDiskTopicFiles(),
      this.listJournalDates(),
    ]);
    const reconciled = reconcileSchedulerMemoryIndex(index?.content ?? "", diskTopicFiles);
    const soulContent = soul?.content ?? "";
    return {
      isSoulInitialized: isSchedulerSoulInitialized(soulContent),
      journalDates,
      reconciledIndex: reconciled.annotatedContent,
      soulContent,
      staleFiles: reconciled.stale,
      unindexedFiles: reconciled.unindexed,
      userProfileContent: userProfile?.content ?? "",
    };
  }

  public async listJournals(
    before?: string,
    limit: number = DEFAULT_SCHEDULER_JOURNAL_LIMIT,
  ): Promise<SchedulerJournalPage> {
    if (before !== undefined && !isValidCalendarDate(before)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "journalBefore 必须为合法的 YYYY-MM-DD 日期",
      );
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SCHEDULER_JOURNAL_LIMIT) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        `journalLimit 必须为 1 到 ${MAX_SCHEDULER_JOURNAL_LIMIT} 之间的整数`,
      );
    }
    const allDates = await this.listJournalDates();
    const filtered = before === undefined ? allDates : allDates.filter((date) => date < before);
    const selected = filtered.slice(0, limit);
    const entries: SchedulerJournalEntrySummary[] = [];
    for (const date of selected) {
      const sourceId = `memory/journal/${date}.md`;
      try {
        const doc = await this.readFile(sourceId);
        entries.push({
          date,
          preview: extractSchedulerMemoryPreview(doc.content, 220),
          sourceId,
          title: extractSchedulerMemoryTitle(doc.content, `${date}.md`),
        });
      } catch (error: unknown) {
        if (
          error instanceof SchedulerMemoryServiceError &&
          error.code === SchedulerMemoryErrorCode.NOT_FOUND
        ) {
          continue;
        }
        entries.push({
          date,
          preview: "",
          sourceId,
          title: date,
        });
      }
    }
    const lastSelected = selected.at(-1);
    return {
      entries,
      ...(filtered.length > limit && lastSelected !== undefined
        ? { nextBefore: lastSelected }
        : {}),
    };
  }

  private requireSource(sourceId: string): ParsedSchedulerMemorySource {
    const parsed = parseSchedulerMemorySourceId(sourceId);
    if (parsed === null) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件路径不合法，仅允许 SOUL.md、memory/_index.md、memory/user-profile.md、memory/<topic>.md 或 memory/journal/YYYY-MM-DD.md",
      );
    }
    return parsed;
  }

  private async getCanonicalRoot(): Promise<string> {
    try {
      return await realpath(this.schedulerRoot);
    } catch (error: unknown) {
      if (isEnoent(error)) {
        throw new SchedulerMemoryServiceError(
          SchedulerMemoryErrorCode.NOT_FOUND,
          "调度记忆根目录尚未初始化",
        );
      }
      throw error;
    }
  }

  private async resolveExistingFilePath(
    parsed: ParsedSchedulerMemorySource,
  ): Promise<{ canonicalPath: string; canonicalRoot: string }> {
    const canonicalRoot = await this.getCanonicalRoot();
    const candidatePath = resolve(canonicalRoot, ...parsed.relativeSegments);
    await this.assertAncestorsNotSymlinks(canonicalRoot, parsed.relativeSegments);
    let linkStat: Awaited<ReturnType<typeof lstat>>;
    try {
      linkStat = await lstat(candidatePath);
    } catch (error: unknown) {
      if (isEnoent(error)) {
        throw new SchedulerMemoryServiceError(SchedulerMemoryErrorCode.NOT_FOUND, "记忆文件不存在");
      }
      throw error;
    }
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件必须为普通 Markdown 文件，禁止符号链接",
      );
    }
    const canonicalPath = await realpath(candidatePath);
    if (!isPathWithin(canonicalRoot, canonicalPath)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件路径超出调度记忆根目录",
      );
    }
    return { canonicalPath, canonicalRoot };
  }

  private async prepareWriteTarget(
    parsed: ParsedSchedulerMemorySource,
  ): Promise<{ canonicalRoot: string; parentCanonicalPath: string; targetPath: string }> {
    await mkdir(this.schedulerRoot, { recursive: true });
    const canonicalRoot = await realpath(this.schedulerRoot);
    const parentSegments = parsed.relativeSegments.slice(0, -1);
    let currentDir = canonicalRoot;
    for (const segment of parentSegments) {
      currentDir = join(currentDir, segment);
      try {
        const info = await lstat(currentDir);
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.INVALID,
            "调度记忆子目录存在非法符号链接或非目录节点",
          );
        }
      } catch (error: unknown) {
        if (isEnoent(error)) {
          await mkdir(currentDir);
        } else {
          throw error;
        }
      }
    }
    const parentCanonicalPath = await realpath(currentDir);
    if (!isPathWithin(canonicalRoot, parentCanonicalPath)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆目录超出调度记忆根目录",
      );
    }
    const targetPath = join(parentCanonicalPath, parsed.fileName);
    if (!isPathWithin(canonicalRoot, targetPath)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件路径超出调度记忆根目录",
      );
    }
    return { canonicalRoot, parentCanonicalPath, targetPath };
  }

  private async assertAncestorsNotSymlinks(
    canonicalRoot: string,
    relativeSegments: readonly string[],
  ): Promise<void> {
    let current = canonicalRoot;
    for (const segment of relativeSegments.slice(0, -1)) {
      current = join(current, segment);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.INVALID,
            "调度记忆目录不允许符号链接",
          );
        }
      } catch (error: unknown) {
        if (isEnoent(error)) {
          throw new SchedulerMemoryServiceError(
            SchedulerMemoryErrorCode.NOT_FOUND,
            "记忆文件不存在",
          );
        }
        throw error;
      }
    }
  }

  private async readOptionalExisting(
    parsed: ParsedSchedulerMemorySource,
    canonicalRoot: string,
    targetPath: string,
  ): Promise<SchedulerMemoryDocument | null> {
    let linkStat: Awaited<ReturnType<typeof lstat>>;
    try {
      linkStat = await lstat(targetPath);
    } catch (error: unknown) {
      if (isEnoent(error)) return null;
      throw error;
    }
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "目标路径不是普通 Markdown 文件",
      );
    }
    const canonicalPath = await realpath(targetPath);
    if (!isPathWithin(canonicalRoot, canonicalPath)) {
      throw new SchedulerMemoryServiceError(
        SchedulerMemoryErrorCode.INVALID,
        "记忆文件路径超出调度记忆根目录",
      );
    }
    return this.readCanonicalDocument(parsed, canonicalPath);
  }

  private async readCanonicalDocument(
    parsed: ParsedSchedulerMemorySource,
    canonicalPath: string,
  ): Promise<SchedulerMemoryDocument> {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(canonicalPath, "r");
    } catch (error: unknown) {
      if (isEnoent(error)) {
        throw new SchedulerMemoryServiceError(SchedulerMemoryErrorCode.NOT_FOUND, "记忆文件不存在");
      }
      throw error;
    }
    try {
      const fileStat = await handle.stat();
      if (!fileStat.isFile() || fileStat.size > MAX_SCHEDULER_MEMORY_BYTES) {
        throw new SchedulerMemoryServiceError(
          SchedulerMemoryErrorCode.INVALID,
          "记忆文件不是可读 Markdown 文件或超过 512 KiB 上限",
        );
      }
      const buffer = Buffer.alloc(MAX_SCHEDULER_MEMORY_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_SCHEDULER_MEMORY_BYTES) {
        throw new SchedulerMemoryServiceError(
          SchedulerMemoryErrorCode.INVALID,
          "记忆文件内容超过 512 KiB 上限",
        );
      }
      const content = buffer.subarray(0, bytesRead).toString("utf8");
      return {
        content,
        isProtected: parsed.isProtected,
        revision: computeSchedulerMemoryRevision(content),
        sourceId: parsed.sourceId,
        updatedAt: Math.trunc(fileStat.mtimeMs),
      };
    } finally {
      await handle.close();
    }
  }

  private async readOptionalDocument(sourceId: string): Promise<SchedulerMemoryDocument | null> {
    try {
      return await this.readFile(sourceId);
    } catch (error: unknown) {
      if (
        error instanceof SchedulerMemoryServiceError &&
        error.code === SchedulerMemoryErrorCode.NOT_FOUND
      ) {
        return null;
      }
      throw error;
    }
  }

  private async listDiskTopicFiles(): Promise<readonly string[]> {
    try {
      const canonicalRoot = await this.getCanonicalRoot();
      const memStat = await lstat(this.memoryDir);
      if (memStat.isSymbolicLink() || !memStat.isDirectory()) return [];
      const canonicalMemDir = await realpath(this.memoryDir);
      if (!isPathWithin(canonicalRoot, canonicalMemDir)) return [];
      const entries = await readdir(canonicalMemDir, { withFileTypes: true });
      return entries
        .filter(
          (entry) => entry.isFile() && !entry.isSymbolicLink() && isValidTopicFileName(entry.name),
        )
        .map((entry) => entry.name)
        .toSorted();
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      if (
        error instanceof SchedulerMemoryServiceError &&
        error.code === SchedulerMemoryErrorCode.NOT_FOUND
      ) {
        return [];
      }
      throw error;
    }
  }

  private async listJournalDates(): Promise<readonly string[]> {
    try {
      const canonicalRoot = await this.getCanonicalRoot();
      const journalStat = await lstat(this.journalDir);
      if (journalStat.isSymbolicLink() || !journalStat.isDirectory()) return [];
      const canonicalJournalDir = await realpath(this.journalDir);
      if (!isPathWithin(canonicalRoot, canonicalJournalDir)) return [];
      const entries = await readdir(canonicalJournalDir, { withFileTypes: true });
      return entries
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.isSymbolicLink() &&
            entry.name.endsWith(".md") &&
            isValidCalendarDate(entry.name.slice(0, -3)),
        )
        .map((entry) => entry.name.slice(0, -3))
        .toSorted()
        .reverse();
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      if (
        error instanceof SchedulerMemoryServiceError &&
        error.code === SchedulerMemoryErrorCode.NOT_FOUND
      ) {
        return [];
      }
      throw error;
    }
  }

  private async withWriteLock<T>(sourceId: string, operation: () => Promise<T>): Promise<T> {
    const key = process.platform === "win32" ? sourceId.toLowerCase() : sourceId;
    const previous = this.writeLocks.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(operation);
    this.writeLocks.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.writeLocks.get(key) === pending) {
        this.writeLocks.delete(key);
      }
    }
  }
}
