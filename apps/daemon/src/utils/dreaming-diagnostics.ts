import { isError } from "es-toolkit";

export interface DreamingFailureDetails {
  durationMs?: number;
  errorName?: string;
  lastToolName?: string;
  message: string;
  modelError?: string;
  reviewedRuns?: number;
  stopReason?: string;
  toolCalls?: number;
  totalRuns?: number;
}

const MAX_DIAGNOSTIC_TEXT_LENGTH = 500;
const TRANSIENT_MODEL_ERROR_PATTERN =
  /connection|timeout|timed out|econnreset|etimedout|enotfound|socket|network|fetch failed|429|502|503|504|rate limit|overloaded/i;

// 判断模型报错是否属于可安全重试的瞬时网络或网关故障。
export function isTransientDreamingModelError(message: string | undefined): boolean {
  return message !== undefined && TRANSIENT_MODEL_ERROR_PATTERN.test(message);
}

// 清理错误文案中的凭据特征、绝对路径和多余空白，避免敏感信息进入日志。
export function sanitizeDreamingDiagnosticText(value: string): string {
  const sanitized = value
    .replaceAll(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replaceAll(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|xoxb|xoxp)-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replaceAll(/\b(?:api[_-]?key|authorization|cookie|token)\s*[:=]\s*[^\s,;]+/gi, "[redacted]")
    .replaceAll(/[A-Za-z]:\\[^\s"'`]+/g, "[path]")
    .replaceAll(/\/(?:Users|home|var|tmp|etc|opt|private)\/[^\s"'`]+/g, "[path]")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (!sanitized) return "Unknown error";
  return sanitized.length > MAX_DIAGNOSTIC_TEXT_LENGTH
    ? `${sanitized.slice(0, MAX_DIAGNOSTIC_TEXT_LENGTH - 3)}...`
    : sanitized;
}

// 携带脱敏诊断信息的 Dreaming 任务异常，供 Worker 经 IPC 上报主 daemon 日志。
export class DreamingTaskError extends Error {
  public readonly details: DreamingFailureDetails;

  public constructor(message: string, details: Omit<DreamingFailureDetails, "message"> = {}) {
    const cleanMessage = sanitizeDreamingDiagnosticText(message);
    super(cleanMessage);
    this.name = "DreamingTaskError";
    this.details = {
      ...details,
      message: cleanMessage,
      ...(details.modelError === undefined
        ? {}
        : { modelError: sanitizeDreamingDiagnosticText(details.modelError) }),
    };
  }
}

// 将任意异常转换为安全可序列化的诊断对象。
export function toDreamingFailureDetails(
  error: unknown,
  context: Omit<DreamingFailureDetails, "errorName" | "message"> = {},
): DreamingFailureDetails {
  if (error instanceof DreamingTaskError) {
    return {
      ...context,
      ...error.details,
    };
  }
  const errorName = isError(error) && error.name ? error.name : undefined;
  const rawMessage = isError(error) ? error.message : typeof error === "string" ? error : "Unknown error";
  return {
    ...context,
    ...(errorName === undefined ? {} : { errorName }),
    message: sanitizeDreamingDiagnosticText(rawMessage),
    ...(context.modelError === undefined
      ? {}
      : { modelError: sanitizeDreamingDiagnosticText(context.modelError) }),
  };
}
