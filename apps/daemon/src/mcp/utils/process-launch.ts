import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { type AgentDesktopLaunchConfig, resolveAgentDesktopLaunch } from "@pi-harness/computer-use";
import { McpAuthMode, McpTransport } from "../../schemas/mcp.js";
import type { McpConnectionContext } from "../client-manager.js";
import { McpError, McpErrorCode } from "../errors.js";
import type { McpProcessLaunch } from "../transports/stdio.js";
import { isComputerUseMcpServer } from "./computer-use-server.js";
import { validateMcpCredential } from "./credential.js";

/** 固定搜索路径不读取 daemon PATH；不允许项目内的同名程序劫持启动命令。 */
const MCP_EXECUTABLE_DIRECTORIES = [
  dirname(process.execPath),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

const PLAYWRIGHT_MCP_COMMAND = "pi-playwright-mcp";
const PLAYWRIGHT_MCP_SERVER_NAME = "__pi_plugin_app__:playwright:playwright";

/** 从 daemon 依赖解析官方 CLI 和它在 stdio 沙箱中需要读取的包目录。 */
function resolvePlaywrightMcp() {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve("@playwright/mcp/package.json");
  const requireFromMcp = createRequire(manifest);
  const directory = dirname(manifest);
  return {
    cli: join(directory, "cli.js"),
    readPaths: [
      directory,
      dirname(requireFromMcp.resolve("playwright/package.json")),
      dirname(requireFromMcp.resolve("playwright-core/package.json")),
    ],
  };
}

/** 校验工作区和可执行文件，生成 stdio 传输层的启动参数。 */
export async function prepareMcpProcessLaunch(
  context: McpConnectionContext,
  signal: AbortSignal,
): Promise<McpProcessLaunch> {
  signal.throwIfAborted();
  const config = context.server.config;
  if (config.transport !== McpTransport.STDIO)
    throw new McpError(McpErrorCode.INVALID_CONFIG, "MCP 本地进程配置无效");
  const credential =
    context.credential === undefined ? undefined : validateMcpCredential(context.credential);
  if (credential !== undefined && credential.material.mode !== McpAuthMode.STATIC) {
    throw new McpError(McpErrorCode.CREDENTIAL_INVALID, "stdio 服务仅支持环境变量凭据");
  }
  let cwd: string;
  let command: string | undefined;
  const hasHostAccess = isComputerUseMcpServer(context.server);
  const isPlaywrightPlugin =
    context.server.name === PLAYWRIGHT_MCP_SERVER_NAME && config.command === PLAYWRIGHT_MCP_COMMAND;
  let playwright: ReturnType<typeof resolvePlaywrightMcp> | undefined;
  let agentDesktop: AgentDesktopLaunchConfig | undefined;
  try {
    cwd = await realpath(context.workspaceRoot);
    if (cwd !== resolve(context.workspaceRoot)) throw new Error("workspace identity changed");
    if (!(await stat(cwd)).isDirectory()) throw new Error("invalid workspace");
    // 使用 daemon 自身的 Node 或内置 agent-desktop 原生二进制，兼容独立部署和 Tauri 打包。
    if (isPlaywrightPlugin) playwright = resolvePlaywrightMcp();
    if (hasHostAccess) {
      agentDesktop = await resolveAgentDesktopLaunch();
      command = agentDesktop.command;
    } else {
      const candidates = playwright
        ? [process.execPath]
        : isAbsolute(config.command)
          ? [config.command]
          : config.command.includes("/") || config.command.includes("\\")
            ? []
            : MCP_EXECUTABLE_DIRECTORIES.map((path) => join(path, config.command));
      for (const candidate of candidates) {
        try {
          const resolved = await realpath(candidate);
          await access(resolved, constants.X_OK);
          if ((await stat(resolved)).isFile()) {
            command = resolved;
            break;
          }
        } catch (error: unknown) {
          // 搜索路径中的缺失或不可执行项可跳过，其余配置在下方统一失败。
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code))
            )
          )
            throw error;
        }
      }
    }
  } catch {
    throw new McpError(McpErrorCode.INVALID_CONFIG, "MCP 工作区或启动程序不可访问");
  }
  if (command === undefined)
    throw new McpError(McpErrorCode.INVALID_CONFIG, "MCP 启动程序不存在或不可执行，请使用绝对路径");
  signal.throwIfAborted();
  return {
    commandId: `mcp:${context.server.id}:${context.ownerId}`,
    command,
    args: playwright ? [playwright.cli, ...config.args] : [...config.args],
    cwd,
    readPaths: agentDesktop
      ? [...agentDesktop.readPaths]
      : [command, ...(playwright?.readPaths ?? [])],
    environment: agentDesktop
      ? agentDesktop.environment
      : {
          PATH: MCP_EXECUTABLE_DIRECTORIES.join(delimiter),
          LANG: "en_US.UTF-8",
        },
    hasHostAccess,
    credentials:
      credential?.material.mode === McpAuthMode.STATIC ? credential.material.environment : {},
  };
}
