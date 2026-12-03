# computer-use

基于 [`vercel-labs/agent-desktop`](https://github.com/vercel-labs/agent-desktop) 的跨平台本地 Computer Use 适配层，支持 macOS（AX API）、Windows（UI Automation）和 Linux（AT-SPI）。

## 模块职责

- `src/contract.ts`（公开子路径 `@pi-harness/computer-use/contract`）：浏览器安全的跨平台权限、平台枚举与类型定义，供 daemon 与 Web 共用。
- `src/binary.ts`：解析内置 npm 依赖 `agent-desktop` 对应当前操作系统与架构的原生二进制及平台 helper（绕过 Node 启动包装层且不依赖 `postinstall`），并构造最小受控环境变量；可选通过 `AGENT_DESKTOP_BINARY_PATH` 覆盖测试二进制路径。
- `src/status.ts`：调用 `agent-desktop status` 和 `agent-desktop permissions --request` 获取实时跨平台权限、支持表面与状态目录隐私状态。
- `src/utils/tool-policy.ts`：
  - 过滤不暴露给 Agent 的 MCP 工具（`desktop_skills_*`、`desktop_sandbox_*`、`desktop_trace_export`、`desktop_key_down`/`key_up`/`mouse_down`/`mouse_up`）。
  - 对剩余 `desktop_*` 工具进行分类（`system_info`、`observation`、`sensitive_read`、`batch`、`action`）。
  - 阻止观察、启动或操控 PI Harness 自身与 macOS / Windows / Linux 常见终端应用，同时校验 `desktop_batch` 内部子命令，并禁止通过 `output_path` / `out` 写入任意宿主机文件路径。
- `src/prompts/system-prompt.ts`：提供启用 Computer Use MCP 时注入 Run 的精简系统提示词 `COMPUTER_USE_SYSTEM_PROMPT`。

## 插件与操作指引

内置插件位于 `packages/tools/src/plugins/computer-use/`：

- `.app.json`：声明内置 stdio MCP App（`pi-agent-desktop` + `["mcp"]`），由 daemon 的 `prepareMcpProcessLaunch` 校验固定内置身份后直接启动对应平台 `agent-desktop mcp`。
- `skills/computer-use/SKILL.md` 及 `references/{macos,windows,linux}.md`：同步维护 `agent-desktop` 内置 `desktop_skills_get` 的核心工作流与三平台排障指引，供 Agent 通过 PI Harness `load_skill` 按需加载。

## 平台与权限说明

- **macOS（13+，arm64 / x64）**：需要辅助功能权限（观察与操作）与屏幕录制权限（截图）；可在「设置 → 电脑操控」触发权限请求或打开对应系统设置页。内置 `agent-desktop-macos-helper` 由 `AGENT_DESKTOP_MACOS_HELPER_PATH` 自动传入。
- **Windows（10 1809+，x64 / arm64）**：通过 UI Automation 在当前登录用户的交互桌面会话中运行，无需额外隐私弹窗；受 Windows UIPI 约束，普通权限进程无法向管理员提权窗口发送输入。
- **Linux（x64 / arm64，X11 / Wayland）**：需要 `at-spi2-core`（含 `dc0dc33` 修复，如 Ubuntu 24.04+）及可达的 AT-SPI 会话总线；若包管理器跳过了 `agent-desktop` 的 `postinstall` 脚本且在 X11 下需要剪贴板功能，请确认 `agent-desktop-linux-clipboard-owner` 位于二进制同级目录（Tauri 桌面打包脚本会自动处理）。

更多 MCP 接入与审批规则见 [MCP 使用说明](../../docs/mcp-usage.md)。
