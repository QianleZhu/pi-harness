import type { CallToolResult } from "@modelcontextprotocol/client";
import type {
  ExternalToolPreparationFailure,
  PreparedExternalTools,
} from "@pi-harness/agent-runtime";
import {
  COMPUTER_USE_SYSTEM_PROMPT,
  ComputerUseToolCategory,
  classifyComputerUseTool,
  isExcludedComputerUseTool,
  readComputerUseTargetApp,
  validateComputerUseToolArgs,
} from "@pi-harness/computer-use";
import { ToolPermission, type ToolPolicy } from "@pi-harness/policy";
import { createToolFingerprint, type ToolRegistration } from "@pi-harness/tools";
import type { McpClientManager } from "../mcp/client-manager.js";
import { McpError, McpErrorCode } from "../mcp/errors.js";
import { describeMcpTool } from "../mcp/prompts/tool-description.js";
import { createMcpApprovalSummary } from "../mcp/utils/approval-summary.js";
import { isComputerUseMcpServer } from "../mcp/utils/computer-use-server.js";
import { redactMcpText } from "../mcp/utils/credential-redaction.js";
import { createMcpToolAlias } from "../mcp/utils/tool-alias.js";
import { readMcpToolContent } from "../mcp/utils/tool-result.js";
import { compileMcpToolSchema, normalizeMcpToolSchema } from "../mcp/utils/tool-schema.js";
import type { AppSettingRepository, SessionRepository } from "../storage/database.js";
import type { McpServerService } from "./mcp-server-service.js";

function readComputerUseErrorMessage(
  result: CallToolResult,
  credential: Parameters<typeof redactMcpText>[1],
): string {
  const text = result.content?.find((block) => block.type === "text")?.text;
  if (text === undefined || text.trim().length === 0) {
    return "Computer Use MCP 执行失败";
  }
  return redactMcpText(text, credential).slice(0, 8_192);
}

function createComputerUsePolicy(input: {
  appSettings: AppSettingRepository;
  identity: string;
  serverName: string;
  summarize: (args: unknown) => string;
  toolName: string;
  verify: (args: unknown, signal: AbortSignal) => Promise<void>;
  runSignal: AbortSignal;
}): ToolPolicy {
  const approvalSignal = (signal?: AbortSignal) =>
    AbortSignal.any([input.runSignal, AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  const defaultCategory = classifyComputerUseTool(input.toolName, undefined);
  return {
    allowRepeatedCalls:
      defaultCategory === ComputerUseToolCategory.SYSTEM_INFO ||
      defaultCategory === ComputerUseToolCategory.OBSERVATION ||
      defaultCategory === ComputerUseToolCategory.BATCH,
    allowAiApproval: true,
    allowInFullAccess: true,
    permission: ToolPermission.USER_APPROVAL,
    resolveGrant: async (args, signal) => {
      await input.verify(args, approvalSignal(signal));
      const category = classifyComputerUseTool(input.toolName, args);
      const app = readComputerUseTargetApp(args);
      const isObservation = category === ComputerUseToolCategory.OBSERVATION;
      const isSystemInfo = category === ComputerUseToolCategory.SYSTEM_INFO;
      const isBatch = category === ComputerUseToolCategory.BATCH;
      const isSensitiveRead = category === ComputerUseToolCategory.SENSITIVE_READ;
      return {
        allowSession: isSystemInfo || isBatch || (isObservation && app === null),
        allowSimilar: isObservation && app !== null,
        fingerprint: createToolFingerprint([
          input.identity,
          input.toolName,
          isObservation && app ? { app: app.appId } : args,
        ]),
        isGranted:
          isObservation && app !== null
            ? input.appSettings.isComputerUseAppAllowed(app.appId)
            : false,
        target: app ? app.name : `${input.serverName} / ${input.toolName}`,
        ...(isBatch && app
          ? {
              sessionFingerprint: createToolFingerprint([
                input.identity,
                input.toolName,
                { app: app.appId },
              ]),
            }
          : {}),
        summary: isObservation
          ? `观察本机应用界面（${input.toolName}）\n${input.summarize(args)}`
          : isBatch
            ? `批量执行桌面操作（${input.toolName}）\n${input.summarize(args)}`
            : input.summarize(args),
        risk: isObservation
          ? "该操作会读取本机应用的可访问性结构、界面元素或窗口截图。"
          : isSystemInfo
            ? "该操作会读取本机桌面状态、权限信息或运行中的应用/窗口列表。"
            : isSensitiveRead
              ? "该操作会读取当前系统剪贴板内容，可能包含密码、令牌或其他敏感信息。"
              : isBatch
                ? "该批量调用会顺序执行多项桌面操作且非原子回滚，可能更改应用数据。"
                : "该操作会向本机应用发送点击、输入、快捷键或窗口控制动作，可能更改应用数据。",
      };
    },
    storeGrant: async (args, signal) => {
      await input.verify(args, approvalSignal(signal));
      const category = classifyComputerUseTool(input.toolName, args);
      const app =
        category === ComputerUseToolCategory.OBSERVATION ? readComputerUseTargetApp(args) : null;
      if (!app) {
        throw new McpError(McpErrorCode.INVALID_CONFIG, "该操作缺少可持久授权的目标应用标识");
      }
      input.appSettings.grantComputerUseApp(app, Date.now());
    },
  };
}

export class McpToolService {
  public constructor(
    private readonly servers: McpServerService,
    private readonly clients: McpClientManager,
    private readonly sessions: SessionRepository,
    private readonly appSettings: AppSettingRepository,
  ) {}

  public readonly prepare = async (
    sessionId: string,
    workspaceRoot: string,
    signal: AbortSignal,
  ): Promise<PreparedExternalTools> => {
    const session = this.sessions.find(sessionId);
    if (!session || session.workspaceRoot !== workspaceRoot)
      throw new McpError(McpErrorCode.NOT_FOUND, "MCP 会话上下文不可用");
    const failures: ExternalToolPreparationFailure[] = [];
    const registrations: ToolRegistration[] = [];
    let hasComputerUseTools = false;
    for (const server of this.servers.list()) {
      if (!server.enabled || !server.isTrusted) continue;
      const registrationStart = registrations.length;
      try {
        const context = await this.servers.authorizeConnection(
          server.id,
          sessionId,
          workspaceRoot,
          signal,
        );
        const isComputerUse = isComputerUseMcpServer(server);
        const catalog = this.servers.getCatalog(server.id);
        if (catalog === null) {
          throw new McpError(
            McpErrorCode.CAPABILITY_UNAVAILABLE,
            "MCP 能力目录尚未加载，请在设置中刷新状态",
          );
        }
        for (const tool of catalog.tools) {
          if (isComputerUse && isExcludedComputerUseTool(tool.name)) continue;
          const serializedDefinition = JSON.stringify(tool.raw);
          if (redactMcpText(serializedDefinition, context.credential) !== serializedDefinition)
            throw new McpError(
              McpErrorCode.CREDENTIAL_INVALID,
              "MCP 工具定义包含连接凭据，已阻止暴露给模型",
            );
          if (tool.name.length > 512)
            throw new McpError(McpErrorCode.LIMIT_EXCEEDED, "MCP 工具名称超过长度限制");
          const schema = compileMcpToolSchema(tool.inputSchema);
          if (tool.outputSchema) normalizeMcpToolSchema(tool.outputSchema);
          const definitionHash = tool.definitionFingerprint;
          const setting = this.servers.getToolSetting(server.id, tool.name, definitionHash);
          if (!setting.enabled) continue;
          const identity = createToolFingerprint([
            server.id,
            server.revision,
            context.credential?.identity ?? null,
            context.credential?.revision ?? null,
            definitionHash,
          ]);
          const verify = async (args: unknown, requestSignal: AbortSignal): Promise<void> => {
            requestSignal.throwIfAborted();
            this.servers.verifyContext(context);
            if (!schema.validate(args).valid)
              throw new McpError(McpErrorCode.INVALID_CONFIG, "MCP 工具参数不符合 schema");
            if (isComputerUse) {
              try {
                validateComputerUseToolArgs(tool.name, args);
              } catch (error: unknown) {
                throw new McpError(
                  McpErrorCode.INVALID_CONFIG,
                  error instanceof Error ? error.message : "Computer Use 工具参数被策略拒绝",
                );
              }
            }
            const current = this.servers.getCatalog(server.id);
            const currentTool = current?.tools.find((item) => item.name === tool.name);
            if (
              current === null ||
              !currentTool ||
              currentTool.definitionFingerprint !== definitionHash
            )
              throw new McpError(
                McpErrorCode.CONFIG_CONFLICT,
                "MCP 工具定义已变更，请开始新一轮运行",
              );
            this.servers.verifyContext(context);
            requestSignal.throwIfAborted();
          };
          const genericPolicy: ToolPolicy = {
            allowAiApproval: true,
            allowInFullAccess: true,
            permission: ToolPermission.USER_APPROVAL,
            resolveGrant: async (args, approvalSignal) => {
              await verify(
                args,
                AbortSignal.any([
                  signal,
                  AbortSignal.timeout(15_000),
                  ...(approvalSignal ? [approvalSignal] : []),
                ]),
              );
              const argumentsFingerprint = createToolFingerprint(args);
              return {
                allowSimilar: true,
                fingerprint: createToolFingerprint([identity, args]),
                isGranted: this.servers.isToolGrantActive({
                  argumentsFingerprint,
                  configRevision: server.revision,
                  definitionFingerprint: definitionHash,
                  identity: context.credential?.identity ?? "anonymous",
                  now: Date.now(),
                  serverId: server.id,
                  toolName: tool.name,
                  workspaceId: session.workspaceId,
                }),
                target: `${server.name} / ${tool.name}`,
                summary: createMcpApprovalSummary(tool.name, args, context.credential),
                risk: "参数将发送给该服务，可能读取或修改外部数据；无法保证撤销。",
              };
            },
            storeGrant: async (args, approvalSignal) => {
              const grantSignal = AbortSignal.any([
                signal,
                AbortSignal.timeout(15_000),
                ...(approvalSignal ? [approvalSignal] : []),
              ]);
              await verify(args, grantSignal);
              this.servers.grantTool({
                argumentsFingerprint: createToolFingerprint(args),
                configRevision: server.revision,
                createdAt: Date.now(),
                definitionFingerprint: definitionHash,
                identity: context.credential?.identity ?? "anonymous",
                serverId: server.id,
                toolName: tool.name,
                workspaceId: session.workspaceId,
              });
            },
          };
          registrations.push({
            source: `mcp:${server.id}:${server.revision}:${definitionHash}`,
            searchDescription: tool.description ?? "",
            timeoutMs: server.config.requestTimeoutMs,
            policy:
              setting.trustedReadOnly && !isComputerUse
                ? { permission: ToolPermission.READ_ONLY }
                : isComputerUse
                  ? createComputerUsePolicy({
                      appSettings: this.appSettings,
                      identity,
                      runSignal: signal,
                      serverName: server.name,
                      summarize: (args) =>
                        createMcpApprovalSummary(tool.name, args, context.credential),
                      toolName: tool.name,
                      verify,
                    })
                  : genericPolicy,
            tool: {
              name: createMcpToolAlias(server.name, tool.name),
              label: `${server.name} / ${tool.name}`,
              description: describeMcpTool(
                server.name,
                tool.name,
                (tool.description ?? "").slice(0, 4096),
              ),
              parameters: schema.model,
              executionMode: "sequential",
              execute: async (_toolCallId, args, executionSignal) => {
                const requestSignal = AbortSignal.any([
                  signal,
                  ...(executionSignal ? [executionSignal] : []),
                ]);
                await verify(args, requestSignal);
                const lease = await this.clients.acquire(context, requestSignal);
                // No retries: a lost response does not prove the external side effect failed.
                let result: Awaited<ReturnType<typeof lease.client.callTool>>;
                try {
                  result = await lease.client.callTool(
                    {
                      name: tool.name,
                      arguments: args as Record<string, unknown>,
                    },
                    {
                      signal: AbortSignal.any([requestSignal, lease.signal]),
                      timeout: server.config.requestTimeoutMs,
                    },
                  );
                } catch {
                  throw new Error(
                    "MCP_RESULT_UNKNOWN: 未取得确定结果，外部操作可能已执行；请核实后再发起新调用",
                  );
                } finally {
                  lease.release();
                }
                if (result.isError) {
                  if (isComputerUse) {
                    throw new Error(readComputerUseErrorMessage(result, context.credential));
                  }
                  throw new Error("MCP_TOOL_FAILED: 外部服务报告工具执行失败");
                }
                return {
                  content: readMcpToolContent(result, context.credential),
                  details: {
                    source: "mcp",
                    serverId: server.id,
                    serverName: server.name,
                    toolName: tool.name,
                    configRevision: server.revision,
                    definitionHash,
                  },
                };
              },
            },
          });
        }
        hasComputerUseTools ||= isComputerUse && registrations.length > registrationStart;
      } catch (error: unknown) {
        registrations.splice(registrationStart);
        if (!(error instanceof McpError)) throw error;
        failures.push({
          displayName: server.name,
          message: error.message,
          source: `mcp:${server.id}:${server.revision}`,
        });
      }
    }
    return {
      contexts: hasComputerUseTools
        ? [
            {
              content: COMPUTER_USE_SYSTEM_PROMPT,
              label: "Computer Use",
              type: "computer-use",
            },
          ]
        : [],
      failures,
      registrations,
      release: async () => {},
    };
  };
}
