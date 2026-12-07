import { randomBytes } from "node:crypto";
import { join } from "node:path";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { AgentManager, HarnessEventType } from "@pi-harness/agent-runtime";
import { MemoryService } from "@pi-harness/memory";
import { ApprovalPolicy } from "@pi-harness/policy";
import { AVAILABLE_PLUGINS, resolveRegisteredPluginSkills } from "@pi-harness/tools";
import Fastify from "fastify";
import { type HarnessConfig, loadHarnessConfig } from "../config/index.js";
import { McpClientManager } from "../mcp/client-manager.js";
import { McpDiscovery } from "../mcp/discovery.js";
import { createMcpTransportFactory } from "../mcp/transports/factory.js";
import { registerAppSettingsRoutes } from "../routes/app-settings-routes.js";
import { registerAuthRoutes } from "../routes/auth-routes.js";
import { registerBoardTaskRoutes } from "../routes/board-task-routes.js";
import { registerDesktopRoutes } from "../routes/desktop-routes.js";
import { registerDispatchQueueRoutes } from "../routes/dispatch-queue-routes.js";
import { registerHealthRoutes } from "../routes/health-routes.js";
import { registerMcpRoutes } from "../routes/mcp-routes.js";
import { registerMemoryRoutes } from "../routes/memory-routes.js";
import { registerProviderRoutes } from "../routes/provider-routes.js";
import { registerSchedulerMemoryRoutes } from "../routes/scheduler-memory-routes.js";
import { registerSchedulerRoutes } from "../routes/scheduler-routes.js";
import { registerSchedulerTraceRoutes } from "../routes/scheduler-trace-routes.js";
import { registerSessionRoutes } from "../routes/session-routes.js";
import { registerSkillConnectionRoutes } from "../routes/skill-connection-routes.js";
import { registerTaskCenterRoutes } from "../routes/task-center-routes.js";
import { registerWorkspaceRoutes } from "../routes/workspace-routes.js";
import {
  BoardTaskStatus,
  DispatchSource,
  SessionRunDispatchStatus,
  TaskCenterEventType,
} from "../schemas/board-task.js";
import { AppSettingsService } from "../services/app-settings-service.js";
import { BoardTaskService } from "../services/board-task-service.js";
import { ComputerUsePermissionService } from "../services/computer-use-permission-service.js";
import { DreamingReaderService } from "../services/dreaming-reader.js";
import { DreamingWorkerHost } from "../services/dreaming-worker-host.js";
import { FileOpenService } from "../services/file-open-service.js";
import { HumanInteractionService } from "../services/human-interaction-service.js";
import { McpDiagnosticsService } from "../services/mcp-diagnostics-service.js";
import { McpOAuthService } from "../services/mcp-oauth-service.js";
import { McpServerService } from "../services/mcp-server-service.js";
import { McpToolService } from "../services/mcp-tool-service.js";
import { MemoryRecorderService } from "../services/memory-recorder.js";
import { ProviderService } from "../services/provider-service.js";
import { SchedulerMemoryService } from "../services/scheduler-memory-service.js";
import { SchedulerService } from "../services/scheduler-service.js";
import { SessionEventService } from "../services/session-event-service.js";
import { SessionService } from "../services/session-service.js";
import { SessionSlotScheduler } from "../services/session-slot-scheduler.js";
import {
  resolvePluginAppCredential,
  SkillConnectionService,
} from "../services/skill-connection-service.js";
import { TaskWorkerService } from "../services/task-worker-service.js";
import { WorkspaceService } from "../services/workspace-service.js";
import { SessionEventBroker } from "../sse/session-event-broker.js";
import { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import { AllowedCommandPrefixStore } from "../storage/allowed-command-prefix-store.js";
import { openHarnessDatabase } from "../storage/database.js";
import { McpCredentialStore } from "../storage/mcp-credential-store.js";
import { FileCredentialStore } from "../storage/provider-credential-store.js";
import { loadSandboxCredentials } from "../storage/sandbox-credential-store.js";
import { SchedulerSegmentStore } from "../storage/scheduler-segment-store.js";
import { SchedulerTraceStore } from "../storage/scheduler-trace-store.js";
import { SessionEventStore } from "../storage/session-event-store.js";
import { SkillCredentialStore } from "../storage/skill-credential-store.js";
import { TaskWorkerStore } from "../storage/task-worker-store.js";
import { isDesktopRequestAllowed } from "../utils/request-security.js";

const LOCAL_WEB_ORIGINS = new Set(["http://127.0.0.1:5173", "http://localhost:5173"]);

export async function createServer(config: HarnessConfig = loadHarnessConfig()) {
  const server = Fastify({
    logger: {
      level: config.logLevel,
    },
  });
  const database = openHarnessDatabase(config.databasePath);
  const allowedCommandPrefixes = AllowedCommandPrefixStore.open(config.allowedCommandPrefixesPath);
  const fileOpen = new FileOpenService(database.appSettings);
  const computerUsePermissions = new ComputerUsePermissionService(fileOpen);
  const credentials = await FileCredentialStore.open(config.credentialsPath);
  const skillCredentials = await SkillCredentialStore.open(config.skillCredentialsPath);
  const mcpCredentials = await McpCredentialStore.open(
    join(config.globalRoot, "mcp-credentials.json"),
  );
  const protectedLocalPorts = [
    config.port,
    ...[config.webUrl, config.skillGatewayUrl].map((value) => {
      const url = new URL(value);
      return Number(url.port || (url.protocol === "https:" ? 443 : 80));
    }),
  ];
  const protectedPaths = [config.globalRoot];
  let mcpOAuth: McpOAuthService;
  let skillConnections: SkillConnectionService | null = null;
  const mcpClients = new McpClientManager(
    createMcpTransportFactory(
      (context) => mcpServers.verifyContext(context),
      (context) => mcpOAuth.createAuthProvider(context),
      protectedLocalPorts,
      config.globalRoot,
      protectedPaths,
      () => database.appSettings.getApprovalPolicy() === ApprovalPolicy.FULL_ACCESS,
    ),
    (error) => server.log.warn({ code: error.code }, "MCP client lifecycle warning"),
    (context) => mcpServers.verifyContext(context),
  );
  const mcpServers = new McpServerService(
    database.mcpServers,
    mcpCredentials,
    (id) => mcpClients.invalidateServer(id),
    (mcpServer) => resolvePluginAppCredential(mcpServer, skillCredentials),
    async (mcpServer, signal) => {
      await skillConnections?.refreshPluginAppCredential(mcpServer, signal);
    },
    async (mcpServer) =>
      (await skillConnections?.invalidatePluginAppCredential(mcpServer)) ?? false,
  );
  let dreamingWorker: DreamingWorkerHost | undefined;
  const appSettings = new AppSettingsService(
    database.appSettings,
    config.globalRoot,
    database.dreaming,
    () => mcpClients.invalidateAll(),
    () => dreamingWorker?.isActive() ?? false,
  );
  mcpOAuth = new McpOAuthService(config, mcpServers, protectedLocalPorts);
  const mcpDiagnostics = new McpDiagnosticsService(mcpServers, mcpClients, new McpDiscovery());
  const sandboxCredentials = await loadSandboxCredentials(config.sandboxCredentialsPath);
  skillConnections = new SkillConnectionService(
    skillCredentials,
    database.appSettings,
    config.skillGatewayUrl,
    config.skillOAuthClients,
    mcpServers,
    (mcpServer) => {
      void mcpClients
        .invalidateServer(mcpServer.id)
        .then(() =>
          mcpDiagnostics.test(
            mcpServer.id,
            { expectedRevision: mcpServer.revision },
            AbortSignal.timeout(30_000),
          ),
        )
        .catch((error: unknown) => {
          server.log.warn(
            { err: error, serverId: mcpServer.id },
            "Plugin app MCP catalog refresh failed",
          );
        });
    },
  );
  await skillConnections.synchronizeApps();
  const mcpWarmupController = new AbortController();
  const mcpWarmup = mcpDiagnostics.initializeCatalogs(
    mcpWarmupController.signal,
    (serverId, error) => {
      server.log.warn({ err: error, serverId }, "MCP catalog warmup failed");
    },
  );
  const skillGatewayToken = randomBytes(32).toString("base64url");
  const eventStore = new SessionEventStore(config.sessionsPath);
  await eventStore.initialize();
  const schedulerMemory = new SchedulerMemoryService(config.schedulerRoot);
  await schedulerMemory.initialize();
  const schedulerTraces = new SchedulerTraceStore(config.schedulerRoot, (details) => {
    server.log.warn(details, "Skipped incomplete trailing scheduler trace line");
  });
  await schedulerTraces.initialize();
  const schedulerSegments = new SchedulerSegmentStore(config.schedulerRoot);
  await schedulerSegments.initialize();
  const taskWorkerStore = new TaskWorkerStore(config.schedulerRoot);
  await taskWorkerStore.initialize();
  database.scheduler.recoverProcessingInboxOnStartup(Date.now());
  const broker = new SessionEventBroker();
  const taskCenterBroker = new TaskCenterEventBroker();
  const interactions = new HumanInteractionService();
  const boardTasks = new BoardTaskService(
    database.boardTasks,
    database.taskSessions,
    database.dispatchQueue,
    database.sessions,
    database.workspaces,
    database.appSettings,
    eventStore,
    interactions,
    taskCenterBroker,
  );
  const sessionEvents = new SessionEventService(database.sessions, eventStore, broker, boardTasks);
  let slotScheduler: SessionSlotScheduler | undefined;
  let taskWorkers: TaskWorkerService | undefined;
  let schedulerService: SchedulerService | undefined;
  // Run 开始在事件写入前登记，结束在 JSONL 持久化后进入待分析状态；同步通知并发槽位调度器、TaskWorker 结果收集与审批/提问直推卡片。
  sessionEvents.setRunLifecycleObserver((event, phase) => {
    if (phase === "after") {
      void schedulerService?.handleSessionHarnessEvent(event).catch((error: unknown) => {
        server.log.error(
          { err: error, sessionId: event.sessionId, type: event.type },
          "Scheduler direct card bridge failed",
        );
      });
    }
    if (!event.runId) return;
    if (phase === "before" && event.type === HarnessEventType.RUN_STARTED) {
      const session = database.sessions.find(event.sessionId);
      if (!session) throw new Error("Dreaming session not found");
      database.dreaming.recordRunStart({
        runId: event.runId,
        workspaceId: session.workspaceId,
        sessionId: event.sessionId,
        timestamp: event.timestamp,
      });
    }
    if (
      phase === "after" &&
      (event.type === HarnessEventType.RUN_COMPLETED ||
        event.type === HarnessEventType.RUN_FAILED ||
        event.type === HarnessEventType.RUN_ABORTED)
    ) {
      database.dreaming.recordRunEnd(event.runId, event.timestamp);
      slotScheduler?.recordRunTerminalEvent(event);
      void taskWorkers?.handleSessionRunTerminalEvent(event).catch((error: unknown) => {
        server.log.error(
          { err: error, runId: event.runId, sessionId: event.sessionId },
          "Task run result extraction failed",
        );
      });
    }
  });
  await sessionEvents.recoverInterruptedRuns();
  const getRegisteredGlobalSkills = () =>
    resolveRegisteredPluginSkills(
      database.appSettings.getInstalledSkillCollectionIds(),
      database.appSettings.getDisabledSkillCollectionSkillIds(),
    );
  const mcpTools = new McpToolService(
    mcpServers,
    mcpClients,
    database.sessions,
    database.appSettings,
  );
  let agents: AgentManager | undefined;
  let sessions: SessionService | undefined;
  const providers = await ProviderService.create(
    database.providerSettings,
    credentials,
    (providerId) =>
      (agents?.isProviderActive(providerId) ?? false) ||
      (sessions?.isProviderActive(providerId) ?? false) ||
      (taskWorkers?.isProviderActive(providerId) ?? false) ||
      (schedulerService?.isProviderActive(providerId) ?? false) ||
      (dreamingWorker?.isProviderActive(providerId) ?? false),
    () => dreamingWorker?.isActive() ?? false,
  );
  providers.setAvailabilityObserver(() => dreamingWorker?.providersChanged());
  const memoryRecorder = new MemoryRecorderService(database.dreaming, database.memories);
  const memories = new MemoryService(
    database.memories,
    new DreamingReaderService(
      config.globalRoot,
      database.dreaming,
      database.memories,
      database.sessions,
      eventStore,
      database.userProfiles,
    ),
    memoryRecorder,
    database.userProfiles,
  );
  agents = new AgentManager(
    sessionEvents.handle,
    interactions.requestApproval,
    interactions.requestInput,
    protectedPaths,
    config.globalRoot,
    config.webSearchUrl,
    config.skillGatewayUrl,
    skillGatewayToken,
    getRegisteredGlobalSkills,
    (directory) => !database.appSettings.getDisabledSkillDirectories().includes(directory),
    () => allowedCommandPrefixes.getAll(),
    () => sandboxCredentials,
    memories,
    mcpTools.prepare,
    async (providerId, modelId) => (await providers.resolveRunModel(providerId, modelId)).model,
    (error, context) =>
      server.log.error({ err: error, ...context }, "Command process lifecycle failed"),
  );
  const workspaces = new WorkspaceService(
    database.workspaces,
    config.globalRoot,
    config.defaultWorkspaceRoot,
    database.appSettings,
    fileOpen,
    config.skillGatewayUrl,
    getRegisteredGlobalSkills,
  );
  await workspaces.ensureDefaultWorkspace();
  sessions = new SessionService(
    database.sessions,
    database.workspaces,
    database.appSettings,
    allowedCommandPrefixes,
    eventStore,
    sessionEvents,
    boardTasks,
    providers,
    agents,
    interactions,
    (error, context) => {
      server.log.error({ err: error, ...context }, "Session run failed outside Agent events");
    },
    protectedPaths,
    database.dreaming,
  );
  const initializedSlotScheduler = new SessionSlotScheduler(
    database.dispatchQueue,
    database.sessions,
    database.taskSessions,
    database.appSettings,
    database.boardTasks,
    taskCenterBroker,
    {
      followUpRun: (sessionId, runId, input) => sessions.followUpRun(sessionId, runId, input),
      getActiveRunId: (sessionId) => agents.getActiveRunId(sessionId),
      isSessionActive: (sessionId) => sessions.isSessionActive(sessionId),
      startRun: (sessionId, input) => sessions.startRun(sessionId, input),
      steerRun: (sessionId, runId, input) => sessions.steerRun(sessionId, runId, input),
    },
    {
      syncSessionQueueChanged: (sessionId) => {
        boardTasks.syncSessionQueueChanged(sessionId);
        taskWorkers?.onSessionExecutionChanged(sessionId);
      },
    },
    (error, context) => {
      server.log.error({ err: error, ...context }, "Queued session run failed to start");
    },
  );
  slotScheduler = initializedSlotScheduler;
  boardTasks.setTaskSlotStateObserver((taskId, options) => {
    initializedSlotScheduler.syncTaskSlot(taskId, options);
  });
  sessions.setRunSettledObserver((sessionId, runId) => {
    initializedSlotScheduler.onSessionRunFinished(sessionId, runId);
    taskWorkers?.onSessionExecutionChanged(sessionId);
  });
  sessions.setUserAbortedSessionObserver((sessionId) => {
    taskWorkers?.handleUserPausedSession(sessionId);
  });
  const initializedTaskWorkers = new TaskWorkerService(
    database.boardTasks,
    database.taskSessions,
    database.dispatchQueue,
    database.sessions,
    database.workspaces,
    database.appSettings,
    database.scheduler,
    schedulerSegments,
    taskWorkerStore,
    schedulerMemory,
    eventStore,
    interactions,
    taskCenterBroker,
    {
      createSession: async (input) => {
        const defaultModel = database.appSettings.getDefaultModel();
        if (!defaultModel) {
          throw new Error("未配置默认模型，无法为任务创建会话");
        }
        const session = await sessions.create({
          ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
          modelId: defaultModel.modelId,
          providerId: defaultModel.providerId,
          ...(defaultModel.thinkingLevel === undefined
            ? {}
            : { thinkingLevel: defaultModel.thinkingLevel }),
          ...(input.title === undefined ? {} : { title: input.title }),
          workspaceId: input.workspaceId,
        });
        // 新会话入库后即可进入普通侧栏，首条指令可能仍在排队。
        taskCenterBroker.publish(TaskCenterEventType.SESSION_CREATED, { sessionId: session.id });
        return session;
      },
      deliverToSession: async (input) => {
        const result = await initializedSlotScheduler.enqueueOrDeliver({
          ...(input.deliveryMode === undefined ? {} : { deliveryMode: input.deliveryMode }),
          input: input.input,
          ...(input.originImMessageId === undefined
            ? {}
            : { originImMessageId: input.originImMessageId }),
          sessionId: input.sessionId,
          source: input.source,
        });
        if (result.status === SessionRunDispatchStatus.QUEUED) {
          return { queued: true };
        }
        return { queued: false, runId: result.runId };
      },
      isSessionActive: (sessionId) => sessions.isSessionActive(sessionId),
      stopSession: (sessionId) => {
        const activeRunId = agents.getActiveRunId(sessionId);
        return activeRunId === null ? false : agents.abort(sessionId, activeRunId);
      },
    },
    {
      attachSession: (input) => boardTasks.attachSession(input),
      loadTaskView: (taskId) => boardTasks.loadViewById(taskId),
      syncTaskExecution: (taskId, timestamp) => boardTasks.syncTaskExecution(taskId, timestamp),
      syncTaskSlot: (taskId, options) => initializedSlotScheduler.syncTaskSlot(taskId, options),
    },
    async () => {
      const modelSetting =
        database.appSettings.getSchedulerModel() ?? database.appSettings.getDefaultModel();
      if (!modelSetting) {
        throw new Error("未配置调度模型或默认模型");
      }
      return providers.resolveRunModel(modelSetting.providerId, modelSetting.modelId);
    },
    (error, context) => {
      server.log.error({ err: error, ...context }, "TaskWorker execution failed");
    },
  );
  taskWorkers = initializedTaskWorkers;
  const initializedScheduler = new SchedulerService(
    database.scheduler,
    schedulerSegments,
    schedulerTraces,
    schedulerMemory,
    database.boardTasks,
    database.taskSessions,
    database.sessions,
    database.workspaces,
    eventStore,
    taskCenterBroker,
    boardTasks,
    initializedTaskWorkers,
    () => initializedSlotScheduler.getSlotSnapshot(),
    (sessionId) => {
      const activeRunId = agents.getActiveRunId(sessionId);
      return activeRunId === null ? false : agents.abort(sessionId, activeRunId);
    },
    async () => {
      const modelSetting =
        database.appSettings.getSchedulerModel() ?? database.appSettings.getDefaultModel();
      if (!modelSetting) {
        throw new Error("未配置调度模型或默认模型");
      }
      const resolved = await providers.resolveRunModel(
        modelSetting.providerId,
        modelSetting.modelId,
      );
      return {
        model: resolved.model,
        streamFn: resolved.streamFn,
        ...(modelSetting.thinkingLevel === undefined
          ? {}
          : { thinkingLevel: modelSetting.thinkingLevel }),
      };
    },
    (error, context) => {
      server.log.error({ err: error, ...context }, "Scheduler turn failed");
    },
  );
  schedulerService = initializedScheduler;
  boardTasks.setTaskWorkerHooks({
    isActive: (taskId) => initializedTaskWorkers.isAwaitingResult(taskId),
    onDeleted: (taskId) => {
      void initializedTaskWorkers
        .stopTask(taskId)
        .then(() => taskWorkerStore.deleteWorkerHistory(taskId))
        .catch(() => undefined);
    },
    onReopened: (taskId, prompt) => {
      void initializedTaskWorkers
        .dispatchTaskObjective({ instruction: prompt, taskId })
        .catch((error: unknown) => {
          server.log.error({ err: error, taskId }, "Reopened TaskWorker dispatch failed");
        });
    },
    onResolveCards: (taskId, resolution) => {
      initializedScheduler.resolveTaskActionCards(taskId, resolution);
    },
    stop: (taskId) => initializedTaskWorkers.stopTask(taskId),
  });
  initializedSlotScheduler.setTaskWorkerAwaitingResultCheck((taskId) =>
    initializedTaskWorkers.isAwaitingResult(taskId),
  );
  initializedSlotScheduler.setQueuePausedResolvedObserver(() => {
    initializedScheduler.resolveQueuePausedNotices();
  });
  appSettings.setConcurrencySettingsObserver(() => {
    initializedSlotScheduler.onSettingsChanged();
  });
  // Worker 不跨进程恢复，启动时依据剩余会话和队列清理旧的执行状态。
  for (const task of database.boardTasks.list({ status: BoardTaskStatus.IN_PROGRESS })) {
    boardTasks.reconcileTask(task.id);
  }
  const startupRecovery = initializedSlotScheduler.recoverOnStartup();
  if (startupRecovery.queuePaused) {
    initializedScheduler.publishQueuePausedNotice(startupRecovery.pausedCount);
    server.log.info(
      {
        newlyPausedCount: startupRecovery.newlyPausedCount,
        pausedCount: startupRecovery.pausedCount,
      },
      "Paused queued dispatch items after daemon restart",
    );
  }
  initializedScheduler.resumePendingUserMessagesOnStartup();
  boardTasks.setSessionOperations({
    deliverPrompt: async (input) => {
      const result = await initializedSlotScheduler.enqueueOrDeliver({
        input: {
          attachments: [],
          prompt: input.prompt,
          references: [],
        },
        sessionId: input.sessionId,
        source: DispatchSource.SCHEDULER,
      });
      if (result.status === SessionRunDispatchStatus.QUEUED) {
        return { queued: true };
      }
      return { runId: result.runId };
    },
    isSessionActive: (sessionId) => sessions.isSessionActive(sessionId),
    stopSession: (sessionId, runId) => (runId === null ? false : agents.abort(sessionId, runId)),
  });
  dreamingWorker = new DreamingWorkerHost(
    {
      databasePath: config.databasePath,
      sessionsPath: config.sessionsPath,
      globalRoot: config.globalRoot,
    },
    credentials,
    (sessionId) => sessions?.isSessionActive(sessionId) ?? false,
    (phase, runIds, details) => {
      const runs = runIds.flatMap((runId) => {
        const run = database.dreaming.findRun(runId);
        return run
          ? [{ runId, sessionId: run.sessionId, workspaceId: run.workspaceId }]
          : [{ runId }];
      });
      server.log.warn(
        { code: "DREAMING_FAILED", phase, runs, ...(details === undefined ? {} : { details }) },
        "Dreaming background task failed",
      );
    },
  );
  dreamingWorker.start();
  await sessions.initializeSearchIndex();
  const allowedHosts = new Set([
    new URL(config.webUrl).host,
    `${config.host}:${config.port}`,
    new URL(config.skillGatewayUrl).host,
    ...AVAILABLE_PLUGINS.flatMap(({ oauth }) =>
      oauth?.callbackUrl === undefined ? [] : [new URL(oauth.callbackUrl).host],
    ),
    ...[...LOCAL_WEB_ORIGINS].map((origin) => new URL(origin).host),
  ]);
  if (config.githubOAuth !== null) {
    allowedHosts.add(new URL(config.githubOAuth.callbackUrl).host);
  }
  server.addHook("onRequest", async (request, reply) => {
    const host = request.headers.host;
    if (host === undefined || !allowedHosts.has(host)) {
      return reply.status(403).send({
        code: "INVALID_REQUEST_HOST",
        message: "The request host is not allowed",
      });
    }
    if (request.url.startsWith("/api/") && !isDesktopRequestAllowed(config, request)) {
      return reply.status(401).send({
        code: "DESKTOP_AUTH_REQUIRED",
        message: "Desktop authorization is required",
      });
    }
  });

  await server.register(cors, {
    credentials: true,
    origin(origin, callback) {
      if (origin === undefined || origin === config.webUrl || LOCAL_WEB_ORIGINS.has(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("Origin is not allowed"), false);
    },
  });

  server.addHook("onClose", async () => {
    mcpWarmupController.abort();
    await mcpWarmup;
    fileOpen.close();
    computerUsePermissions.close();
    workspaces.close();
    await dreamingWorker.close();
    await initializedScheduler.close();
    await initializedTaskWorkers.close();
    initializedSlotScheduler.close();
    await sessions.close();
    await mcpServers.close();
    await mcpClients.close();
    await providers.close();
    broker.clear();
    taskCenterBroker.clear();
    database.close();
  });

  await registerAuthRoutes(server, config, database.authSessions, fileOpen);
  await registerAppSettingsRoutes(server, config, appSettings, fileOpen, computerUsePermissions);
  await registerBoardTaskRoutes(server, config, boardTasks);
  await registerDispatchQueueRoutes(server, config, initializedSlotScheduler);
  await registerHealthRoutes(server);
  await registerMcpRoutes(server, config, mcpServers, mcpDiagnostics, mcpOAuth);
  await registerMemoryRoutes(server, config, memories);
  await registerProviderRoutes(server, config, providers);
  await registerSchedulerMemoryRoutes(server, config, schedulerMemory);
  await registerSchedulerRoutes(server, config, initializedScheduler);
  await registerSchedulerTraceRoutes(server, schedulerTraces);
  await registerSessionRoutes(server, config, sessions, broker, initializedSlotScheduler);
  await registerSkillConnectionRoutes(server, config, skillConnections, skillGatewayToken);
  await registerTaskCenterRoutes(server, taskCenterBroker);
  await registerWorkspaceRoutes(server, config, workspaces);

  if (config.webDistPath !== null) {
    await registerDesktopRoutes(server, config);
    await server.register(fastifyStatic, { root: config.webDistPath });
    server.setNotFoundHandler((request, reply) => {
      if (
        request.method === "GET" &&
        !request.url.startsWith("/api/") &&
        request.headers.accept?.includes("text/html")
      ) {
        return reply.sendFile("index.html");
      }
      return reply.status(404).send({ code: "NOT_FOUND", message: "Route not found" });
    });
  }

  return server;
}
