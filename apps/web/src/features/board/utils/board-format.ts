import type { InputRequestedData } from "@pi-harness/agent-runtime/harness-event";
import { UserInputRequestKind } from "@pi-harness/agent-runtime/user-input";
import { isPlainObject } from "es-toolkit";
import type { BoardTask } from "../api/board-task-api";
import {
  BOARD_TASK_STATUS_LABELS,
  BoardTaskStatus,
  SchedulerMemoryStatus,
  TaskSessionExecutionStatus,
} from "../constants/board-task";

export type HeroUiChipColor = "accent" | "danger" | "default" | "success" | "warning";

const BOARD_TASK_SUMMARIZING_STATUS = "summarizing";
type BoardTaskDisplayStatus = BoardTaskStatus | typeof BOARD_TASK_SUMMARIZING_STATUS;

/** 区分 Session 执行与 Worker 在回收会话结果后继续汇总的阶段。 */
export function getBoardTaskDisplayStatus(task: BoardTask): BoardTaskDisplayStatus {
  if (
    task.status === BoardTaskStatus.IN_PROGRESS &&
    task.queueCount === 0 &&
    task.sessions.some((session) => session.executionStatus === TaskSessionExecutionStatus.READY) &&
    task.sessions.every(
      (session) =>
        session.executionStatus === TaskSessionExecutionStatus.READY ||
        session.executionStatus === TaskSessionExecutionStatus.IDLE,
    )
  ) {
    return BOARD_TASK_SUMMARIZING_STATUS;
  }
  return task.status;
}

/** 使用相同的展示状态生成标签文案，避免汇总阶段仍沿用执行中的样式。 */
export function getBoardTaskStatusLabel(status: BoardTaskDisplayStatus): string {
  return status === BOARD_TASK_SUMMARIZING_STATUS ? "汇总中" : BOARD_TASK_STATUS_LABELS[status];
}

export function getTaskSessionStatusColor(status: TaskSessionExecutionStatus): HeroUiChipColor {
  switch (status) {
    case TaskSessionExecutionStatus.RUNNING:
      return "accent";
    case TaskSessionExecutionStatus.WAITING:
    case TaskSessionExecutionStatus.BLOCKED:
      return "warning";
    case TaskSessionExecutionStatus.FAILED:
    case TaskSessionExecutionStatus.ABORTED:
      return "danger";
    case TaskSessionExecutionStatus.READY:
      return "success";
    case TaskSessionExecutionStatus.IDLE:
    case TaskSessionExecutionStatus.QUEUED:
      return "default";
  }
}

export function getSchedulerMemoryStatusColor(status: SchedulerMemoryStatus): HeroUiChipColor {
  switch (status) {
    case SchedulerMemoryStatus.INDEXED:
      return "success";
    case SchedulerMemoryStatus.UNINDEXED:
      return "default";
    case SchedulerMemoryStatus.STALE:
      return "warning";
    case SchedulerMemoryStatus.UNAVAILABLE:
      return "danger";
  }
}

export function formatRelativeTimestamp(timestamp: number): string {
  const deltaMinutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (deltaMinutes < 1) return "刚刚";
  if (deltaMinutes < 60) return `${deltaMinutes} 分钟前`;
  const deltaHours = Math.floor(deltaMinutes / 60);
  if (deltaHours < 24) return `${deltaHours} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", { day: "numeric", month: "short" }).format(timestamp);
}

export function formatClockTime(timestamp: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
  }).format(timestamp);
}

export function formatLocalDateToday(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDateDivider(localDate: string): string {
  const today = formatLocalDateToday();
  if (localDate === today) return "今天";
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = `${yesterdayDate.getFullYear()}-${String(yesterdayDate.getMonth() + 1).padStart(2, "0")}-${String(yesterdayDate.getDate()).padStart(2, "0")}`;
  if (localDate === yesterday) return "昨天";
  return localDate;
}

export function formatCountdownMs(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatDurationCompact(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${minutes}m ${rem}s`;
}

export function formatTokenCountCompact(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function readStringField(
  payload: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function readNumberField(
  payload: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!payload) return null;
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface ParsedSessionHighlight {
  changedFileCount: number;
  roleLabel: string | null;
  sessionId: string;
  status: string;
}

export function readSessionHighlights(
  payload: Record<string, unknown> | null,
): readonly ParsedSessionHighlight[] {
  if (!payload || !Array.isArray(payload.sessionHighlights)) return [];
  const items: ParsedSessionHighlight[] = [];
  for (const raw of payload.sessionHighlights) {
    if (!isPlainObject(raw)) continue;
    const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : null;
    if (!sessionId) continue;
    items.push({
      changedFileCount:
        typeof raw.changedFileCount === "number" && Number.isFinite(raw.changedFileCount)
          ? raw.changedFileCount
          : 0,
      roleLabel: typeof raw.roleLabel === "string" ? raw.roleLabel : null,
      sessionId,
      status: typeof raw.status === "string" ? raw.status : "",
    });
  }
  return items;
}

export function parseInputRequestPayload(payload: Record<string, unknown> | null): {
  inputId: string;
  request: InputRequestedData;
  runId: string;
  sessionId: string;
  taskId: string | null;
  taskTitle: string | null;
} | null {
  if (!payload) return null;
  const inputId = readStringField(payload, "inputId");
  const sessionId = readStringField(payload, "sessionId");
  const runId = readStringField(payload, "runId");
  if (!inputId || !sessionId || !runId) return null;
  const rawQuestions = Array.isArray(payload.questions) ? payload.questions : [];
  const questions: InputRequestedData["questions"] = [];
  for (const raw of rawQuestions) {
    if (!isPlainObject(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id : null;
    const header = typeof raw.header === "string" ? raw.header : "";
    const question = typeof raw.question === "string" ? raw.question : null;
    if (!id || !question) continue;
    const options: Array<{ description?: string; label: string }> = [];
    if (Array.isArray(raw.options)) {
      for (const option of raw.options) {
        if (!isPlainObject(option)) continue;
        if (typeof option.label === "string") {
          options.push({
            ...(typeof option.description === "string" && option.description.length > 0
              ? { description: option.description }
              : {}),
            label: option.label,
          });
        }
      }
    }
    questions.push({
      ...(typeof raw.allowCustomInput === "boolean"
        ? { allowCustomInput: raw.allowCustomInput }
        : typeof raw.allowOther === "boolean"
          ? { allowCustomInput: raw.allowOther }
          : {}),
      header,
      id,
      ...(typeof raw.multiSelect === "boolean" ? { multiSelect: raw.multiSelect } : {}),
      options,
      question,
    });
  }
  if (questions.length === 0) return null;
  const kind =
    payload.kind === UserInputRequestKind.PLAN_REVIEW
      ? UserInputRequestKind.PLAN_REVIEW
      : UserInputRequestKind.QUESTION;
  const expiresAt = readNumberField(payload, "expiresAt") ?? Date.now() + 15 * 60_000;
  return {
    inputId,
    request: {
      expiresAt,
      inputId,
      kind,
      questions,
    },
    runId,
    sessionId,
    taskId: readStringField(payload, "taskId"),
    taskTitle: readStringField(payload, "taskTitle"),
  };
}
