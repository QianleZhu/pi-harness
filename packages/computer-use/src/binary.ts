import { constants } from "node:fs";
import { access, chmod, lstat, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { ComputerUsePlatform } from "./contract.js";

export const COMPUTER_USE_MCP_COMMAND = "pi-agent-desktop";
export const COMPUTER_USE_MCP_ARGS = ["mcp"] as const;

const MACOS_HELPER_NAME = "agent-desktop-macos-helper";
const LINUX_HELPER_NAME = "agent-desktop-linux-clipboard-owner";
const MACOS_HELPER_PATH_ENV = "AGENT_DESKTOP_MACOS_HELPER_PATH";

interface PlatformBinarySpec {
  binaryName: string;
  helperName?: string;
  platform: Exclude<ComputerUsePlatform, typeof ComputerUsePlatform.UNSUPPORTED>;
}

const PLATFORM_BINARY_SPECS: Readonly<Record<string, PlatformBinarySpec>> = {
  "darwin-arm64": {
    binaryName: "agent-desktop-darwin-arm64",
    helperName: MACOS_HELPER_NAME,
    platform: ComputerUsePlatform.MACOS,
  },
  "darwin-x64": {
    binaryName: "agent-desktop-darwin-x64",
    helperName: MACOS_HELPER_NAME,
    platform: ComputerUsePlatform.MACOS,
  },
  "linux-arm64": {
    binaryName: "agent-desktop-linux-arm64",
    helperName: LINUX_HELPER_NAME,
    platform: ComputerUsePlatform.LINUX,
  },
  "linux-x64": {
    binaryName: "agent-desktop-linux-x64",
    helperName: LINUX_HELPER_NAME,
    platform: ComputerUsePlatform.LINUX,
  },
  "win32-arm64": {
    binaryName: "agent-desktop-win32-arm64.exe",
    platform: ComputerUsePlatform.WINDOWS,
  },
  "win32-x64": {
    binaryName: "agent-desktop-win32-x64.exe",
    platform: ComputerUsePlatform.WINDOWS,
  },
};

const SAFE_MACOS_ENV_KEYS = ["HOME", "USER", "TMPDIR", "AGENT_DESKTOP_HOME"] as const;
const SAFE_WINDOWS_ENV_KEYS = [
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "APPDATA",
  "TEMP",
  "TMP",
  "SystemRoot",
  "WINDIR",
  "USERNAME",
  "AGENT_DESKTOP_HOME",
] as const;
const SAFE_LINUX_ENV_KEYS = [
  "HOME",
  "USER",
  "TMPDIR",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "XAUTHORITY",
  "XDG_SESSION_TYPE",
  "AT_SPI_BUS_ADDRESS",
  "AGENT_DESKTOP_HOME",
] as const;

export interface AgentDesktopLaunchConfig {
  binDir: string;
  command: string;
  environment: Readonly<Record<string, string>>;
  platform: Exclude<ComputerUsePlatform, typeof ComputerUsePlatform.UNSUPPORTED>;
  readPaths: readonly string[];
}

export function getHostComputerUsePlatform(
  osPlatform: NodeJS.Platform = process.platform,
  osArch: string = process.arch,
): ComputerUsePlatform {
  return (
    PLATFORM_BINARY_SPECS[`${osPlatform}-${osArch}`]?.platform ?? ComputerUsePlatform.UNSUPPORTED
  );
}

export function getAgentDesktopPlatformSpec(
  osPlatform: NodeJS.Platform = process.platform,
  osArch: string = process.arch,
): PlatformBinarySpec | null {
  return PLATFORM_BINARY_SPECS[`${osPlatform}-${osArch}`] ?? null;
}

async function ensureExecutable(filePath: string, osPlatform: NodeJS.Platform): Promise<string> {
  const resolved = await realpath(filePath);
  const metadata = await stat(resolved);
  if (!metadata.isFile()) {
    throw new Error(`agent-desktop 可执行文件无效：${filePath}`);
  }
  if (osPlatform !== "win32") {
    try {
      await access(resolved, constants.X_OK);
    } catch {
      await chmod(resolved, 0o755);
      await access(resolved, constants.X_OK);
    }
  }
  return resolved;
}

async function resolveOptionalFile(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(candidate);
      if ((await stat(resolved)).isFile()) return resolved;
    } catch (error: unknown) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code))
        )
      ) {
        throw error;
      }
    }
  }
  return null;
}

function buildSafeEnvironment(
  osPlatform: NodeJS.Platform,
  binDir: string,
  macosHelperPath: string | null,
): Record<string, string> {
  const defaultPath =
    osPlatform === "win32"
      ? [
          binDir,
          dirname(process.execPath),
          join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
        ]
      : [
          binDir,
          dirname(process.execPath),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
        ];

  const env: Record<string, string> = {
    LANG: "en_US.UTF-8",
    PATH: defaultPath.join(delimiter),
  };
  const keys =
    osPlatform === "darwin"
      ? SAFE_MACOS_ENV_KEYS
      : osPlatform === "win32"
        ? SAFE_WINDOWS_ENV_KEYS
        : SAFE_LINUX_ENV_KEYS;
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === "string" && value.length > 0) {
      env[key] = value;
    }
  }
  if (macosHelperPath !== null) {
    env[MACOS_HELPER_PATH_ENV] = macosHelperPath;
  }
  return env;
}

/**
 * 解析内置 agent-desktop 原生可执行文件、平台 helper 与受控最小环境变量。
 * 始终优先使用精确平台二进制，绕过 Node launcher 包装层且不依赖 postinstall 链接。
 */
export async function resolveAgentDesktopLaunch(
  override = process.env.AGENT_DESKTOP_BINARY_PATH,
): Promise<AgentDesktopLaunchConfig> {
  const osPlatform = process.platform;
  const osArch = process.arch;
  const spec = getAgentDesktopPlatformSpec(osPlatform, osArch);
  if (spec === null) {
    throw new Error(`当前平台暂不支持 agent-desktop（${osPlatform}-${osArch}）`);
  }

  let binaryCandidate: string;
  let binDir: string;
  if (override !== undefined && override.trim().length > 0) {
    const trimmed = override.trim();
    if (!isAbsolute(trimmed)) {
      throw new Error("AGENT_DESKTOP_BINARY_PATH 必须是绝对路径");
    }
    binaryCandidate = trimmed;
    binDir = dirname(trimmed);
  } else {
    const require = createRequire(import.meta.url);
    const manifestPath = require.resolve("agent-desktop/package.json");
    binDir = join(dirname(manifestPath), "bin");
    binaryCandidate = join(binDir, spec.binaryName);
  }

  const command = await ensureExecutable(binaryCandidate, osPlatform);
  const resolvedBinDir = await realpath(binDir);
  const readPaths = [command, resolvedBinDir];

  let macosHelperPath: string | null = null;
  if (osPlatform === "darwin") {
    const helperOverride = process.env[MACOS_HELPER_PATH_ENV]?.trim();
    if (helperOverride !== undefined && helperOverride.length > 0 && !isAbsolute(helperOverride)) {
      throw new Error(`${MACOS_HELPER_PATH_ENV} 必须是绝对路径`);
    }
    const candidates = helperOverride
      ? [helperOverride]
      : [
          join(resolvedBinDir, `${MACOS_HELPER_NAME}-${osPlatform}-${osArch}`),
          join(resolvedBinDir, MACOS_HELPER_NAME),
        ];
    const foundHelper = await resolveOptionalFile(candidates);
    if (foundHelper !== null) {
      macosHelperPath = await ensureExecutable(foundHelper, osPlatform);
      readPaths.push(macosHelperPath);
    }
  } else if (osPlatform === "linux") {
    try {
      const directory = await lstat(resolvedBinDir);
      if (directory.isDirectory() && (directory.mode & 0o022) !== 0) {
        await chmod(resolvedBinDir, directory.mode & 0o755);
      }
    } catch {
      // 只读部署目录时保持原权限，由 agent-desktop 按需回报诊断。
    }
    const foundHelper = await resolveOptionalFile([
      join(resolvedBinDir, LINUX_HELPER_NAME),
      join(resolvedBinDir, `${LINUX_HELPER_NAME}-linux-${osArch}`),
    ]);
    if (foundHelper !== null) {
      const executableHelper = await ensureExecutable(foundHelper, osPlatform);
      readPaths.push(executableHelper);
    }
  }

  return {
    binDir: resolvedBinDir,
    command,
    environment: buildSafeEnvironment(osPlatform, resolvedBinDir, macosHelperPath),
    platform: spec.platform,
    readPaths,
  };
}
