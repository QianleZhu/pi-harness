import {
  type FileChangedData,
  type HarnessEvent,
  HarnessEventType,
  type RunFailureData,
} from "@pi-harness/agent-runtime";
import { isPlainObject } from "es-toolkit";
import { TaskRunTerminalStatus, type TaskSessionRunResult } from "../schemas/task-worker.js";
import type { TaskSessionRecord } from "../storage/task-session-repository.js";
import { sanitizeSchedulerTraceText } from "./scheduler-trace.js";

export const MAX_TASK_RUN_RESULT_TEXT_LENGTH = 4_000;
export const MAX_TASK_SESSION_SUMMARY_LENGTH = 240;
export const MAX_BOARD_TASK_SUMMARY_LENGTH = 600;

function extractAssistantTextParts(data: unknown): string {
  if (!isPlainObject(data) || data.role !== "assistant" || !Array.isArray(data.content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of data.content) {
    if (isPlainObject(part) && part.type === "text" && typeof part.text === "string") {
      const trimmed = part.text.trim();
      if (trimmed.length > 0) parts.push(trimmed);
    }
  }
  return parts.join("\n\n").trim();
}

function readFailureMessage(data: unknown): string | undefined {
  if (!isPlainObject(data)) return undefined;
  const candidate = data as Partial<RunFailureData>;
  const raw = typeof candidate.message === "string" ? candidate.message.trim() : "";
  if (raw.length === 0) return undefined;
  return sanitizeSchedulerTraceText(raw, 400);
}

function resolveTerminalStatus(eventType: HarnessEvent["type"]): TaskRunTerminalStatus {
  if (eventType === HarnessEventType.RUN_FAILED) return TaskRunTerminalStatus.FAILED;
  if (eventType === HarnessEventType.RUN_ABORTED) return TaskRunTerminalStatus.ABORTED;
  return TaskRunTerminalStatus.COMPLETED;
}

/**
 * 从单个 Session 的 HarnessEvent 流中精确提取某次 runId 的最终可见结果：
 * - 仅扫描顶层主 Agent 的 message.completed（自然排除 subagent.*）；
 * - 只提取 part.type === "text"，严格过滤 thinking 思考链与 toolCall 过程细节；
 * - 汇总本次 runId 的 file.changed 去重路径与脱敏错误/中止原因。
 */
export function extractTaskRunResultFromEvents(
  events: readonly HarnessEvent[],
  runId: string,
  terminalEvent: Pick<HarnessEvent, "data" | "timestamp" | "type">,
): TaskSessionRunResult {
  const changedFileSet = new Set<string>();
  const assistantTexts: string[] = [];

  for (const event of events) {
    if (event.runId !== runId) continue;
    if (event.type === HarnessEventType.FILE_CHANGED) {
      const fileData = event.data as Partial<FileChangedData> | null;
      if (fileData && typeof fileData.path === "string" && fileData.path.trim().length > 0) {
        changedFileSet.add(fileData.path.trim());
      }
      continue;
    }
    if (event.type === HarnessEventType.MESSAGE_COMPLETED) {
      const text = extractAssistantTextParts(event.data);
      if (text.length > 0) {
        assistantTexts.push(text);
      }
    }
  }

  const latestText = assistantTexts.at(-1) ?? "";
  const finalText = sanitizeSchedulerTraceText(latestText, MAX_TASK_RUN_RESULT_TEXT_LENGTH);
  const terminalStatus = resolveTerminalStatus(terminalEvent.type);
  const errorMessage =
    terminalStatus === TaskRunTerminalStatus.COMPLETED
      ? undefined
      : (readFailureMessage(terminalEvent.data) ??
        (terminalStatus === TaskRunTerminalStatus.ABORTED ? "本轮执行已中止" : "本轮执行失败"));

  return {
    changedFiles: [...changedFileSet],
    ...(errorMessage === undefined ? {} : { errorMessage }),
    finalText,
    finishedAt: terminalEvent.timestamp,
    runId,
    terminalStatus,
  };
}

function truncateInline(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** 生成用于 task_sessions.summary 的同步即时规则占位摘要（绝不含思考链）。 */
export function buildSessionRuleSummary(result: TaskSessionRunResult): string {
  const base =
    result.terminalStatus === TaskRunTerminalStatus.COMPLETED
      ? result.finalText || "本轮执行已完成"
      : result.errorMessage || result.finalText || "本轮执行未完成";
  const fileSuffix =
    result.changedFiles.length > 0 ? `（变更 ${result.changedFiles.length} 个文件）` : "";
  const budget = Math.max(20, MAX_TASK_SESSION_SUMMARY_LENGTH - fileSuffix.length);
  return `${truncateInline(base, budget)}${fileSuffix}`;
}

/** 将同一 Task 下多个关联 Session 的摘要聚合为有界的 board_tasks.summary。 */
export function aggregateBoardTaskSummary(links: readonly TaskSessionRecord[]): string {
  const withSummary = links.filter((link) => link.summary.trim().length > 0);
  if (withSummary.length === 0) return "";
  if (withSummary.length === 1) {
    const only = withSummary[0];
    return only ? truncateInline(only.summary, MAX_BOARD_TASK_SUMMARY_LENGTH) : "";
  }
  const segments = withSummary.map((link) => {
    const label = link.roleLabel?.trim() || link.sessionId.slice(0, 8);
    return `[${label}] ${truncateInline(link.summary, 160)}`;
  });
  return truncateInline(segments.join("；"), MAX_BOARD_TASK_SUMMARY_LENGTH);
}
