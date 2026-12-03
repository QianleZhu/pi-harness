import { isPlainObject } from "es-toolkit";
import type { ComputerUseAllowedApp } from "../contract.js";

export const ComputerUseToolCategory = {
  ACTION: "action",
  BATCH: "batch",
  OBSERVATION: "observation",
  SENSITIVE_READ: "sensitive_read",
  SYSTEM_INFO: "system_info",
} as const;

export type ComputerUseToolCategory =
  (typeof ComputerUseToolCategory)[keyof typeof ComputerUseToolCategory];

/**
 * 不向 PI Harness Agent 暴露的 agent-desktop MCP 工具：
 * - skills：已同步维护到 plugins/computer-use/skills/computer-use/SKILL.md，复用 PI Harness Skill 系统
 * - key/mouse hold：agent-desktop 无状态模式下固定 fail-closed
 * - sandbox：VM 生命周期管理不属于本机桌面操控范围
 */
export const EXCLUDED_COMPUTER_USE_TOOLS = new Set<string>([
  "desktop_skills_list",
  "desktop_skills_get",
  "desktop_skills_path",
  "desktop_key_down",
  "desktop_key_up",
  "desktop_mouse_down",
  "desktop_mouse_up",
  "desktop_sandbox_install",
  "desktop_sandbox_create",
  "desktop_sandbox_start",
  "desktop_sandbox_stop",
  "desktop_sandbox_status",
  "desktop_sandbox_list",
  "desktop_sandbox_rm",
  "desktop_sandbox_exec",
  "desktop_trace_export",
]);

const EXCLUDED_BATCH_COMMANDS = new Set<string>([
  "skills",
  "skills-list",
  "skills-get",
  "skills-path",
  "key-down",
  "key-up",
  "mouse-down",
  "mouse-up",
  "sandbox",
  "sandbox-install",
  "sandbox-create",
  "sandbox-start",
  "sandbox-stop",
  "sandbox-status",
  "sandbox-list",
  "sandbox-rm",
  "sandbox-exec",
  "trace-export",
]);

const SYSTEM_INFO_TOOLS = new Set<string>([
  "desktop_status",
  "desktop_version",
  "desktop_list_apps",
  "desktop_list_windows",
  "desktop_list_displays",
  "desktop_list_surfaces",
  "desktop_session_list",
  "desktop_trace_show",
]);

const OBSERVATION_TOOLS = new Set<string>([
  "desktop_snapshot",
  "desktop_find",
  "desktop_screenshot",
  "desktop_get",
  "desktop_is",
  "desktop_wait",
  "desktop_list_notifications",
]);

const PROTECTED_APP_IDENTIFIERS = new Set<string>([
  // PI Harness 自身
  "com.piharness.desktop",
  "com.piharness.computer-use",
  "pi harness",
  "pi-harness",
  "pi-harness-desktop",
  // macOS 与跨平台终端
  "co.zeit.hyper",
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "com.mitchellh.ghostty",
  "dev.warp.warp-stable",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "org.wezfurlong.wezterm",
  "alacritty",
  "ghostty",
  "hyper",
  "iterm",
  "iterm2",
  "kitty",
  "terminal",
  "warp",
  "wezterm",
  // Windows 终端与 Shell
  "windowsterminal",
  "windows terminal",
  "wt",
  "cmd",
  "command prompt",
  "powershell",
  "pwsh",
  "windows powershell",
  "conhost",
  "mintty",
  "git-bash",
  // Linux 终端
  "gnome-terminal",
  "gnome-terminal-server",
  "konsole",
  "xfce4-terminal",
  "xterm",
  "tilix",
  "terminator",
  "foot",
  "rxvt",
  "urxvt",
  "st",
]);

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isExcludedComputerUseTool(toolName: string): boolean {
  return EXCLUDED_COMPUTER_USE_TOOLS.has(toolName);
}

export function isProtectedComputerUseApp(target: string): boolean {
  const normalized = target.trim().toLowerCase();
  if (normalized.length === 0) return false;
  if (PROTECTED_APP_IDENTIFIERS.has(normalized)) return true;
  const leaf = normalized.split(/[\\/]/).pop() ?? normalized;
  const withoutExtension = leaf.replace(/\.(app|exe|desktop)$/i, "");
  return PROTECTED_APP_IDENTIFIERS.has(leaf) || PROTECTED_APP_IDENTIFIERS.has(withoutExtension);
}

export function readComputerUseTargetApp(args: unknown): ComputerUseAllowedApp | null {
  if (!isPlainObject(args) || typeof args.app !== "string") return null;
  const appId = args.app.trim();
  if (appId.length === 0 || appId.length > 200 || hasControlCharacters(appId)) return null;
  return { appId, name: appId };
}

export function classifyComputerUseTool(toolName: string, args: unknown): ComputerUseToolCategory {
  if (toolName === "desktop_batch") return ComputerUseToolCategory.BATCH;
  if (toolName === "desktop_clipboard_get") return ComputerUseToolCategory.SENSITIVE_READ;
  if (toolName === "desktop_permissions") {
    if (isPlainObject(args) && (args.request === true || args.guide === true)) {
      return ComputerUseToolCategory.ACTION;
    }
    return ComputerUseToolCategory.SYSTEM_INFO;
  }
  if (SYSTEM_INFO_TOOLS.has(toolName)) return ComputerUseToolCategory.SYSTEM_INFO;
  if (OBSERVATION_TOOLS.has(toolName)) return ComputerUseToolCategory.OBSERVATION;
  return ComputerUseToolCategory.ACTION;
}

function rejectDisallowedFilePath(toolName: string, args: Record<string, unknown>): void {
  if (
    (toolName === "desktop_screenshot" || toolName === "screenshot") &&
    typeof args.output_path === "string" &&
    args.output_path.trim().length > 0
  ) {
    throw new Error("Computer Use 禁止写入任意宿主机文件路径，请省略 output_path 直接返回截图");
  }
  if (
    (toolName === "desktop_clipboard_get" || toolName === "clipboard-get") &&
    typeof args.out === "string" &&
    args.out.trim().length > 0
  ) {
    throw new Error("Computer Use 禁止通过 clipboard_get 向宿主机写文件，请省略 out 参数");
  }
  if (
    (toolName === "desktop_trace_export" || toolName === "trace-export") &&
    typeof args.out === "string" &&
    args.out.trim().length > 0
  ) {
    throw new Error("Computer Use 禁止向任意宿主机路径导出追踪文件");
  }
}

function validateBatchCommands(commandsJson: unknown): void {
  if (typeof commandsJson !== "string") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(commandsJson);
  } catch {
    throw new Error("desktop_batch 的 commands_json 必须是有效 JSON 数组");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("desktop_batch 的 commands_json 必须是 JSON 数组");
  }
  for (const entry of parsed) {
    if (!isPlainObject(entry)) continue;
    const command = typeof entry.command === "string" ? entry.command.trim().toLowerCase() : "";
    if (
      EXCLUDED_BATCH_COMMANDS.has(command) ||
      command.startsWith("sandbox") ||
      command.startsWith("skills")
    ) {
      throw new Error(`desktop_batch 不允许调用受限子命令：${command}`);
    }
    const entryArgs = isPlainObject(entry.args) ? entry.args : null;
    if (entryArgs === null) continue;
    if (typeof entryArgs.app === "string" && isProtectedComputerUseApp(entryArgs.app)) {
      throw new Error("Computer Use 禁止观察、启动或操控 PI Harness 及终端应用");
    }
    rejectDisallowedFilePath(command, entryArgs);
  }
}

export function validateComputerUseToolArgs(toolName: string, args: unknown): void {
  if (isExcludedComputerUseTool(toolName)) {
    throw new Error(`Computer Use 工具 ${toolName} 已由 Host 策略禁用`);
  }
  if (!isPlainObject(args)) return;
  if (typeof args.app === "string" && isProtectedComputerUseApp(args.app)) {
    throw new Error("Computer Use 禁止观察、启动或操控 PI Harness 及终端应用");
  }
  rejectDisallowedFilePath(toolName, args);
  if (toolName === "desktop_batch") {
    validateBatchCommands(args.commands_json);
  }
}
