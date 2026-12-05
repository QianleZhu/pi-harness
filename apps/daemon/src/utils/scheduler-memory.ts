import { createHash } from "node:crypto";
import { SOUL_PLACEHOLDER_MARKER } from "../prompts/scheduler/memory-templates.js";

export const SCHEDULER_SOUL_SOURCE_ID = "SOUL.md";
export const SCHEDULER_MEMORY_INDEX_SOURCE_ID = "memory/_index.md";
export const SCHEDULER_USER_PROFILE_SOURCE_ID = "memory/user-profile.md";

const PROTECTED_SOURCE_IDS = new Set<string>([
  SCHEDULER_SOUL_SOURCE_ID,
  SCHEDULER_MEMORY_INDEX_SOURCE_ID,
  SCHEDULER_USER_PROFILE_SOURCE_ID,
]);

const REVISION_PATTERN = /^[a-f0-9]{64}$/;
const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const WINDOWS_RESERVED_STEM_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
// 允许英数字、常见符号及 Unicode 字母/中文，禁止路径分隔符、控制字符、空白、Windows 非法字符与隐藏点开头。
const TOPIC_FILENAME_PATTERN = /^[^\s./\\<>:"|?*\p{Cc}][^\s/\\<>:"|?*\p{Cc}]{0,116}\.md$/u;
const INDEX_LINE_PATTERN =
  /^\s*[-*]\s+(?:\[[^\]]+\]\(([^/\\()\s]+\.md)\)|`([^/\\`\s]+\.md)`|([^/\\\s`]+\.md))(?:\s*[—–:-]\s*|\s+)?(.*)$/u;

export const SchedulerMemoryKind = {
  SOUL: "soul",
  USER_PROFILE: "user_profile",
  INDEX: "index",
  TOPIC: "topic",
  JOURNAL: "journal",
} as const;
export type SchedulerMemoryKind = (typeof SchedulerMemoryKind)[keyof typeof SchedulerMemoryKind];

export interface ParsedSchedulerMemorySource {
  date?: string;
  fileName: string;
  isProtected: boolean;
  kind: SchedulerMemoryKind;
  relativeSegments: readonly string[];
  sourceId: string;
}

export interface ReconciledSchedulerMemoryIndex {
  annotatedContent: string;
  indexedEntries: ReadonlyMap<string, string>;
  stale: readonly string[];
  unindexed: readonly string[];
}

export function isValidCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isValidSchedulerMemoryRevision(value: unknown): value is string {
  return typeof value === "string" && REVISION_PATTERN.test(value);
}

export function computeSchedulerMemoryRevision(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function isProtectedSchedulerMemorySource(sourceId: string): boolean {
  return PROTECTED_SOURCE_IDS.has(sourceId);
}

export function parseSchedulerMemorySourceId(
  sourceId: unknown,
): ParsedSchedulerMemorySource | null {
  if (typeof sourceId !== "string" || sourceId.length === 0 || sourceId.length > 160) return null;
  if (sourceId.includes("\\") || sourceId.includes("\0")) return null;
  if (sourceId.startsWith("/") || sourceId.endsWith("/")) return null;

  if (sourceId === SCHEDULER_SOUL_SOURCE_ID) {
    return {
      fileName: "SOUL.md",
      isProtected: true,
      kind: SchedulerMemoryKind.SOUL,
      relativeSegments: ["SOUL.md"],
      sourceId,
    };
  }
  if (sourceId === SCHEDULER_MEMORY_INDEX_SOURCE_ID) {
    return {
      fileName: "_index.md",
      isProtected: true,
      kind: SchedulerMemoryKind.INDEX,
      relativeSegments: ["memory", "_index.md"],
      sourceId,
    };
  }
  if (sourceId === SCHEDULER_USER_PROFILE_SOURCE_ID) {
    return {
      fileName: "user-profile.md",
      isProtected: true,
      kind: SchedulerMemoryKind.USER_PROFILE,
      relativeSegments: ["memory", "user-profile.md"],
      sourceId,
    };
  }

  const parts = sourceId.split("/");
  if (parts[0] !== "memory") return null;

  if (parts.length === 2) {
    const fileName = parts[1];
    if (fileName === undefined || !TOPIC_FILENAME_PATTERN.test(fileName)) return null;
    const stem = fileName.slice(0, -3);
    if (stem.length === 0 || stem.endsWith(".") || WINDOWS_RESERVED_STEM_PATTERN.test(stem)) {
      return null;
    }
    return {
      fileName,
      isProtected: false,
      kind: SchedulerMemoryKind.TOPIC,
      relativeSegments: ["memory", fileName],
      sourceId,
    };
  }

  if (parts.length === 3 && parts[1] === "journal") {
    const fileName = parts[2];
    if (fileName === undefined || !fileName.endsWith(".md")) return null;
    const date = fileName.slice(0, -3);
    if (!isValidCalendarDate(date)) return null;
    return {
      date,
      fileName,
      isProtected: false,
      kind: SchedulerMemoryKind.JOURNAL,
      relativeSegments: ["memory", "journal", fileName],
      sourceId,
    };
  }

  return null;
}

export function isValidTopicFileName(fileName: string): boolean {
  if (fileName === "_index.md" || fileName === "user-profile.md") return false;
  if (!TOPIC_FILENAME_PATTERN.test(fileName)) return false;
  const stem = fileName.slice(0, -3);
  return stem.length > 0 && !stem.endsWith(".") && !WINDOWS_RESERVED_STEM_PATTERN.test(stem);
}

/**
 * 对照 memory/_index.md 与磁盘 memory/*.md 文件生成一致性结果（Pizza 风格）：
 * - 仅识别行首列表项 `- <file>.md` / `* <file>.md`（支持 Markdown 链接与反引号），不误伤正文提及；
 * - user-profile.md 属于常驻一等文档，不计入 unindexed 或主题列表。
 */
export function reconcileSchedulerMemoryIndex(
  indexContent: string,
  diskTopicFiles: readonly string[],
): ReconciledSchedulerMemoryIndex {
  const indexedEntries = new Map<string, string>();
  for (const line of indexContent.split(/\r?\n/)) {
    const match = INDEX_LINE_PATTERN.exec(line);
    if (!match) continue;
    const fileName = match[1] ?? match[2] ?? match[3];
    if (!fileName || fileName === "_index.md" || fileName === "user-profile.md") continue;
    const summary = (match[4] ?? "").trim();
    if (!indexedEntries.has(fileName)) {
      indexedEntries.set(fileName, summary);
    }
  }

  const diskSet = new Set(diskTopicFiles);
  const unindexed = diskTopicFiles
    .filter(
      (file) => file !== "_index.md" && file !== "user-profile.md" && !indexedEntries.has(file),
    )
    .toSorted();
  const stale = [...indexedEntries.keys()].filter((file) => !diskSet.has(file)).toSorted();

  let annotated = indexContent.trimEnd();
  if (unindexed.length > 0 || stale.length > 0) {
    annotated += "\n\n<!-- consistency check (auto-generated) -->";
    for (const file of unindexed) {
      annotated += `\n- ${file} (unindexed)`;
    }
    for (const file of stale) {
      annotated += `\n- ${file} (stale — listed but not found on disk)`;
    }
  }

  return {
    annotatedContent: annotated.length > 0 ? `${annotated}\n` : "",
    indexedEntries,
    stale,
    unindexed,
  };
}

export function isSchedulerSoulInitialized(content: string): boolean {
  return content.trim().length > 0 && !content.includes(SOUL_PLACEHOLDER_MARKER);
}

function stripFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
}

export function extractSchedulerMemoryTitle(content: string, fallbackFileName: string): string {
  const match = /^#{1,3}\s+(.+)$/m.exec(stripFrontmatter(content));
  const heading = match?.[1]?.trim();
  return heading && heading.length > 0 ? heading : fallbackFileName.replace(/\.md$/, "");
}

export function extractSchedulerMemoryPreview(
  content: string,
  maxLength = 220,
  keepLines = false,
): string {
  return stripFrontmatter(content)
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*#/.test(line) &&
        !/^\s*\(empty\)\s*$/i.test(line) &&
        line.trim() !==
          "Long-term, stable facts and collaboration preferences about the user. Update this as you learn more.",
    )
    .join(keepLines ? "\n" : " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(keepLines ? /[^\S\n]+/g : /\s+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLength);
}

function matchSoulNameField(line: string): RegExpExecArray | null {
  return /^(?:[-*+]\s+)?(Nickname|Name|昵称|小名|名字|姓名|名称)\s*[:：]\s*(.*?)\s*$/i.exec(
    line.replace(/\*\*|__|`/g, "").trim(),
  );
}

export function extractSchedulerSoulName(content: string): { line: string; name: string } | null {
  const lines = stripFrontmatter(content)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s*```[^\n]*\n[\s\S]*?^\s*```[^\n]*$/gm, "")
    .split(/\r?\n/);
  const identityIndex = lines.findIndex((line) =>
    /^#{1,6}\s+(?:Identity|身份(?:设定)?|我是谁)\s*$/i.test(line.trim()),
  );
  let section = identityIndex < 0 ? lines : lines.slice(identityIndex + 1);
  const nextHeading = section.findIndex((line) => /^#{1,6}\s/.test(line));
  if (identityIndex >= 0 && nextHeading >= 0) {
    section = section.slice(0, nextHeading);
  }

  const normalize = (raw: string): string | null => {
    const cleaned = raw
      .replace(/\*\*|__|`/g, "")
      .trim()
      .replace(/[（(][^()（）]*[)）]\s*$/, "")
      .trim()
      .replace(/^["'“‘]|["'”’]$/g, "")
      .trim();
    if (
      !cleaned ||
      cleaned.includes(SOUL_PLACEHOLDER_MARKER) ||
      /^(?:\(empty\)|未设置|未命名|暂无|none|null)$/i.test(cleaned)
    ) {
      return null;
    }
    return cleaned.slice(0, 60);
  };

  const fields = section
    .map((line) => ({ field: matchSoulNameField(line), line }))
    .filter((entry): entry is { field: RegExpExecArray; line: string } => entry.field !== null);
  fields.sort(
    (left, right) =>
      Number(/^(?:Name|名字|姓名|名称)$/i.test(left.field[1] ?? "")) -
      Number(/^(?:Name|名字|姓名|名称)$/i.test(right.field[1] ?? "")),
  );
  for (const { field, line } of fields) {
    const candidate = normalize(field[2] ?? "");
    if (candidate !== null) return { line, name: candidate };
  }

  if (identityIndex < 0) return null;
  const firstLine = section.find((line) => line.trim().length > 0);
  if (firstLine === undefined) return null;
  const candidate = normalize(firstLine);
  if (
    candidate !== null &&
    /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}_·'-]{0,29}$/u.test(candidate) &&
    !/^(?:Identity|身份|我是谁|我是|你是|这是|一个)/i.test(candidate) &&
    !/(?:助理|助手|搭档|智能体)/.test(candidate)
  ) {
    return { line: firstLine, name: candidate };
  }
  return null;
}

export function extractSchedulerSoulSummary(
  content: string,
  extractedName: { line: string; name: string } | null,
): string {
  if (!isSchedulerSoulInitialized(content)) return "";
  const filtered = content
    .split(/\r?\n/)
    .filter((line) => line !== extractedName?.line && matchSoulNameField(line) === null)
    .join("\n");
  return extractSchedulerMemoryPreview(filtered, 220, true);
}
