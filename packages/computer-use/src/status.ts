import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isPlainObject } from "es-toolkit";
import { getHostComputerUsePlatform, resolveAgentDesktopLaunch } from "./binary.js";
import {
  type ComputerUsePermissionDetail,
  ComputerUsePermissionState,
  type ComputerUsePermissions,
  ComputerUsePlatform,
} from "./contract.js";

const execFileAsync = promisify(execFile);
const STATUS_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 5 * 60 * 1_000;
const MAX_OUTPUT_BYTES = 256 * 1_024;

function normalizePermissionState(value: unknown): ComputerUsePermissionState {
  switch (value) {
    case ComputerUsePermissionState.GRANTED:
    case ComputerUsePermissionState.DENIED:
    case ComputerUsePermissionState.NOT_REQUIRED:
    case ComputerUsePermissionState.UNKNOWN:
      return value;
    default:
      return ComputerUsePermissionState.UNKNOWN;
  }
}

function readOptionalString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function parsePermissionDetail(value: unknown): ComputerUsePermissionDetail {
  if (!isPlainObject(value)) {
    return { state: ComputerUsePermissionState.UNKNOWN };
  }
  const message = readOptionalString(value, ["message", "detail", "reason"]);
  const suggestion = readOptionalString(value, ["suggestion", "hint", "fix"]);
  return {
    state: normalizePermissionState(value.state),
    ...(message === undefined ? {} : { message }),
    ...(suggestion === undefined ? {} : { suggestion }),
  };
}

function parsePlatform(value: unknown, fallback: ComputerUsePlatform): ComputerUsePlatform {
  switch (value) {
    case ComputerUsePlatform.MACOS:
    case ComputerUsePlatform.WINDOWS:
    case ComputerUsePlatform.LINUX:
      return value;
    default:
      return fallback;
  }
}

function createUnsupportedPermissions(): ComputerUsePermissions {
  const unknown: ComputerUsePermissionDetail = { state: ComputerUsePermissionState.UNKNOWN };
  return {
    accessibility: unknown,
    automation: unknown,
    platform: ComputerUsePlatform.UNSUPPORTED,
    screenRecording: unknown,
    stateRootPrivacyOk: true,
    supported: false,
    supportedSurfaces: [],
    version: null,
  };
}

async function runAgentDesktopCommand(
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const launch = await resolveAgentDesktopLaunch();
  let stdout: string;
  try {
    const result = await execFileAsync(launch.command, [...args], {
      encoding: "utf8",
      env: launch.environment,
      maxBuffer: MAX_OUTPUT_BYTES,
      signal,
      timeout: timeoutMs,
      windowsHide: true,
    });
    stdout = result.stdout;
  } catch (error: unknown) {
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string") {
      const trimmed = error.stdout.trim();
      if (trimmed.startsWith("{")) {
        stdout = trimmed;
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }
  try {
    return JSON.parse(stdout.trim()) as unknown;
  } catch {
    throw new Error("agent-desktop 返回了无效的 JSON 状态响应");
  }
}

function parseStatusEnvelope(
  envelope: unknown,
  fallbackPlatform: ComputerUsePlatform,
): ComputerUsePermissions {
  if (!isPlainObject(envelope)) {
    throw new Error("agent-desktop 状态响应结构无效");
  }
  if (envelope.ok === false) {
    const errorObject = isPlainObject(envelope.error) ? envelope.error : null;
    const message =
      (errorObject ? readOptionalString(errorObject, ["message"]) : undefined) ??
      "读取 agent-desktop 状态失败";
    throw new Error(message);
  }
  const data = isPlainObject(envelope.data) ? envelope.data : null;
  if (data === null) {
    throw new Error("agent-desktop 状态响应缺少 data 字段");
  }
  const permissions = isPlainObject(data.permissions) ? data.permissions : {};
  const privacy = isPlainObject(data.state_root_privacy) ? data.state_root_privacy : null;
  const stateRootPrivacyOk = privacy?.ok !== false;
  const stateRootPrivacyMessage =
    privacy !== null && !stateRootPrivacyOk
      ? readOptionalString(privacy, ["message", "suggestion", "fix", "reason"])
      : undefined;
  const supportedSurfaces = Array.isArray(data.supported_surfaces)
    ? data.supported_surfaces.filter((item): item is string => typeof item === "string")
    : [];
  const version = typeof data.version === "string" && data.version.length > 0 ? data.version : null;

  return {
    accessibility: parsePermissionDetail(permissions.accessibility),
    automation: parsePermissionDetail(permissions.automation),
    platform: parsePlatform(data.platform, fallbackPlatform),
    screenRecording: parsePermissionDetail(permissions.screen_recording),
    ...(stateRootPrivacyMessage === undefined ? {} : { stateRootPrivacyMessage }),
    stateRootPrivacyOk,
    supported: true,
    supportedSurfaces,
    version,
  };
}

export async function queryAgentDesktopStatus(
  signal?: AbortSignal,
): Promise<ComputerUsePermissions> {
  const hostPlatform = getHostComputerUsePlatform();
  if (hostPlatform === ComputerUsePlatform.UNSUPPORTED) {
    return createUnsupportedPermissions();
  }
  const envelope = await runAgentDesktopCommand(["status"], STATUS_TIMEOUT_MS, signal);
  return parseStatusEnvelope(envelope, hostPlatform);
}

export async function requestAgentDesktopPermissions(options?: {
  guide?: boolean;
  signal?: AbortSignal;
}): Promise<ComputerUsePermissions> {
  const hostPlatform = getHostComputerUsePlatform();
  if (hostPlatform === ComputerUsePlatform.UNSUPPORTED) {
    return createUnsupportedPermissions();
  }
  if (hostPlatform === ComputerUsePlatform.MACOS) {
    const flag = options?.guide ? "--guide" : "--request";
    await runAgentDesktopCommand(["permissions", flag], REQUEST_TIMEOUT_MS, options?.signal);
  }
  return queryAgentDesktopStatus(options?.signal);
}
