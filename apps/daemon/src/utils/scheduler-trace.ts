import { isPlainObject } from "es-toolkit";
import {
  type SchedulerTraceDaySummary,
  SchedulerTraceStatus,
  type SchedulerTraceTurn,
} from "../schemas/scheduler-trace.js";

export const MAX_SCHEDULER_TRACE_TEXT_LENGTH = 2_000;
export const MAX_SCHEDULER_TRACE_STEPS = 100;
export const MAX_SCHEDULER_TRACE_INPUTS = 50;
export const MAX_SCHEDULER_TRACE_DISPATCHED_TASKS = 50;
export const MAX_SCHEDULER_TRACE_DETAIL_DEPTH = 4;
export const MAX_SCHEDULER_TRACE_DETAIL_KEYS = 30;
export const MAX_SCHEDULER_TRACE_DETAIL_ARRAY_ITEMS = 30;

const REDACTED_PLACEHOLDER = "[REDACTED]";

const SENSITIVE_KEY_PATTERN =
  /(?:api[-_]?key|auth(?:orization)?|cookie|set[-_]?cookie|token|secret|password|passwd|pwd|credential|private[-_]?key|client[-_]?secret|session[-_]?secret|bearer)/i;

const SECRET_VALUE_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
    replacement: `$1 ${REDACTED_PLACEHOLDER}`,
  },
  {
    pattern:
      /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-proj-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g,
    replacement: REDACTED_PLACEHOLDER,
  },
  {
    pattern:
      /\b(api[_-]?key|authorization|cookie|token|secret|password|credential)\s*([:=])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    replacement: `$1$2${REDACTED_PLACEHOLDER}`,
  },
];

export function formatLocalDate(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 复用调度日志的脱敏规则，保留分页读取需要的完整正文。 */
export function redactSchedulerText(text: string): string {
  let sanitized = text;
  for (const { pattern, replacement } of SECRET_VALUE_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

export function sanitizeSchedulerTraceText(
  text: string,
  maxLength: number = MAX_SCHEDULER_TRACE_TEXT_LENGTH,
): string {
  const sanitized = redactSchedulerText(text);
  if (sanitized.length <= maxLength) {
    return sanitized;
  }
  if (maxLength <= 1) {
    return "…".slice(0, Math.max(0, maxLength));
  }
  return `${sanitized.slice(0, maxLength - 1)}…`;
}

function sanitizeUnknownValue(value: unknown, depth: number, maxTextLength: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") return sanitizeSchedulerTraceText(value, maxTextLength);
  if (depth >= MAX_SCHEDULER_TRACE_DETAIL_DEPTH) {
    return "[TRUNCATED]";
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_SCHEDULER_TRACE_DETAIL_ARRAY_ITEMS)
      .map((item) => sanitizeUnknownValue(item, depth + 1, maxTextLength));
  }
  if (isPlainObject(value)) {
    return sanitizeSchedulerTraceDetail(value, maxTextLength, depth + 1);
  }
  return sanitizeSchedulerTraceText(String(value), maxTextLength);
}

export function sanitizeSchedulerTraceDetail(
  detail: Record<string, unknown>,
  maxTextLength: number = MAX_SCHEDULER_TRACE_TEXT_LENGTH,
  depth = 0,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const entries = Object.entries(detail).slice(0, MAX_SCHEDULER_TRACE_DETAIL_KEYS);
  for (const [key, value] of entries) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = REDACTED_PLACEHOLDER;
      continue;
    }
    if (value === undefined) continue;
    result[key] = sanitizeUnknownValue(value, depth, maxTextLength);
  }
  return result;
}

function toNonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.trunc(value);
}

export function sanitizeSchedulerTraceTurn(turn: SchedulerTraceTurn): SchedulerTraceTurn {
  const startedAt = toNonNegativeInt(turn.startedAt);
  const endedAt = Math.max(startedAt, toNonNegativeInt(turn.endedAt));
  const durationMs = toNonNegativeInt(turn.durationMs);
  const inputTokens = toNonNegativeInt(turn.usage.inputTokens);
  const outputTokens = toNonNegativeInt(turn.usage.outputTokens);
  const cacheReadTokens = toNonNegativeInt(turn.usage.cacheReadTokens);
  const cacheWriteTokens = toNonNegativeInt(turn.usage.cacheWriteTokens);
  const totalTokens = Math.max(
    toNonNegativeInt(turn.usage.totalTokens),
    inputTokens + outputTokens,
  );

  return {
    contextSnapshot: {
      compactTaskCount: toNonNegativeInt(turn.contextSnapshot.compactTaskCount),
      compaction: turn.contextSnapshot.compaction,
      didSplitContext: turn.contextSnapshot.didSplitContext,
      ...(turn.contextSnapshot.estimatedPromptTokens === undefined
        ? {}
        : {
            estimatedPromptTokens: toNonNegativeInt(turn.contextSnapshot.estimatedPromptTokens),
          }),
      loadedMemorySources: turn.contextSnapshot.loadedMemorySources
        .slice(0, 64)
        .map((source) => sanitizeSchedulerTraceText(source, 200)),
      workspaceCount: toNonNegativeInt(turn.contextSnapshot.workspaceCount),
    },
    dispatchedTasks: turn.dispatchedTasks
      .slice(0, MAX_SCHEDULER_TRACE_DISPATCHED_TASKS)
      .map((item) => ({
        action: sanitizeSchedulerTraceText(item.action, 80),
        ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId }),
        taskId: item.taskId,
        ...(item.taskTitle === undefined
          ? {}
          : { taskTitle: sanitizeSchedulerTraceText(item.taskTitle, 200) }),
      })),
    durationMs,
    endedAt,
    ...(turn.error === undefined
      ? {}
      : {
          error: {
            ...(turn.error.code === undefined
              ? {}
              : { code: sanitizeSchedulerTraceText(turn.error.code, 100) }),
            message: sanitizeSchedulerTraceText(turn.error.message, 1_000),
          },
        }),
    inputs: turn.inputs.slice(0, MAX_SCHEDULER_TRACE_INPUTS).map((input) => ({
      ...(input.imMessageId === undefined ? {} : { imMessageId: input.imMessageId }),
      inboxId: input.inboxId,
      kind: input.kind,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      summary: sanitizeSchedulerTraceText(input.summary, MAX_SCHEDULER_TRACE_TEXT_LENGTH),
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    })),
    localDate: turn.localDate,
    modelId: sanitizeSchedulerTraceText(turn.modelId, 200),
    providerId: sanitizeSchedulerTraceText(turn.providerId, 120),
    replyMessageIds: [...turn.replyMessageIds],
    segmentId: turn.segmentId,
    startedAt,
    status: turn.status,
    steps: turn.steps.slice(0, MAX_SCHEDULER_TRACE_STEPS).map((step, index) => ({
      ...(step.detail === undefined ? {} : { detail: sanitizeSchedulerTraceDetail(step.detail) }),
      durationMs: toNonNegativeInt(step.durationMs),
      endedAt: Math.max(toNonNegativeInt(step.startedAt), toNonNegativeInt(step.endedAt)),
      index,
      kind: step.kind,
      label: sanitizeSchedulerTraceText(step.label, 200),
      startedAt: toNonNegativeInt(step.startedAt),
      status: step.status,
      stepId: step.stepId,
    })),
    ...(turn.thinkingLevel === undefined
      ? {}
      : { thinkingLevel: sanitizeSchedulerTraceText(turn.thinkingLevel, 40) }),
    turnId: turn.turnId,
    usage: {
      cacheReadTokens,
      cacheWriteTokens,
      ...(turn.usage.costUsd === undefined ||
      !Number.isFinite(turn.usage.costUsd) ||
      turn.usage.costUsd < 0
        ? {}
        : { costUsd: turn.usage.costUsd }),
      inputTokens,
      outputTokens,
      totalTokens,
    },
  };
}

export function summarizeSchedulerTraceTurns(
  turns: readonly SchedulerTraceTurn[],
): SchedulerTraceDaySummary {
  let completedTurns = 0;
  let failedTurns = 0;
  let totalTokens = 0;
  let totalDurationMs = 0;

  for (const turn of turns) {
    if (turn.status === SchedulerTraceStatus.COMPLETED) {
      completedTurns += 1;
    } else {
      failedTurns += 1;
    }
    totalTokens += turn.usage.totalTokens;
    totalDurationMs += turn.durationMs;
  }

  return {
    completedTurns,
    failedTurns,
    totalDurationMs,
    totalTokens,
    totalTurns: turns.length,
  };
}
