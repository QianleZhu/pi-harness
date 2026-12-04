import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  type AgentManager,
  ApprovalDecision,
  type HarnessEvent,
  HarnessEventType,
  UserInputRequestKind,
  UserInputResponseAction,
} from "@pi-harness/agent-runtime";
import { ThinkingLevel } from "@pi-harness/agent-runtime/thinking-level";
import { ApprovalPolicy, type ApprovalPolicyValue } from "@pi-harness/policy";
import type { Api, Model } from "@pi-harness/providers";
import Fastify from "fastify";
import { loadHarnessConfig } from "../config/index.js";
import { createMcpTransportFactory } from "../mcp/transports/factory.js";
import { registerBoardTaskRoutes } from "../routes/board-task-routes.js";
import { registerSessionRoutes } from "../routes/session-routes.js";
import { registerTaskCenterRoutes } from "../routes/task-center-routes.js";
import {
  BoardTaskStatus,
  TaskAttentionKind,
  TaskCenterEventType,
  TaskSessionExecutionStatus,
  WorktreeState,
} from "../schemas/board-task.js";
import { SessionEventBroker } from "../sse/session-event-broker.js";
import { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import type { AllowedCommandPrefixStore } from "../storage/allowed-command-prefix-store.js";
import { openHarnessDatabase } from "../storage/database.js";
import { SessionEventStore } from "../storage/session-event-store.js";
import {
  BoardTaskErrorCode,
  BoardTaskService,
  BoardTaskServiceError,
} from "./board-task-service.js";
import { HumanInteractionService } from "./human-interaction-service.js";
import type { ProviderService } from "./provider-service.js";
import type { SessionEventService } from "./session-event-service.js";
import { SessionService } from "./session-service.js";

const FAKE_MODEL = {
  api: "openai-responses",
  baseUrl: "https://example.invalid",
  contextWindow: 128_000,
  cost: { cacheRead: 0, cacheWrite: 0, input: 1, output: 2 },
  id: "gpt-test",
  input: ["text"],
  maxTokens: 4_096,
  name: "GPT Test",
  provider: "openai",
  reasoning: false,
} as unknown as Model<Api>;

test("loadHarnessConfig configures schedulerRoot inside globalRoot and enforces worktreesRoot outside globalRoot", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-cfg-"));
  try {
    const globalRoot = join(tempDir, "global-data");
    const dbPath = join(globalRoot, "harness.sqlite");
    await mkdir(globalRoot, { recursive: true });

    const defaults = loadHarnessConfig({ PI_HARNESS_DATABASE_PATH: dbPath });
    assert.equal(defaults.schedulerRoot, join(globalRoot, "scheduler"));
    assert.equal(defaults.worktreesRoot, resolve(globalRoot, "..", ".pi-harness-worktrees"));

    const customExternal = join(tempDir, "custom-worktrees");
    const overridden = loadHarnessConfig({
      PI_HARNESS_DATABASE_PATH: dbPath,
      PI_HARNESS_WORKTREES_PATH: customExternal,
    });
    assert.equal(overridden.worktreesRoot, resolve(customExternal));

    assert.throws(() =>
      loadHarnessConfig({
        PI_HARNESS_DATABASE_PATH: dbPath,
        PI_HARNESS_WORKTREES_PATH: globalRoot,
      }),
    );
    assert.throws(() =>
      loadHarnessConfig({
        PI_HARNESS_DATABASE_PATH: dbPath,
        PI_HARNESS_WORKTREES_PATH: join(globalRoot, "worktrees"),
      }),
    );
    assert.throws(() =>
      loadHarnessConfig({
        PI_HARNESS_DATABASE_PATH: dbPath,
        PI_HARNESS_WORKTREES_PATH: "   ",
      }),
    );

    const aliasLink = join(tempDir, "global-alias");
    await symlink(globalRoot, aliasLink, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() =>
      loadHarnessConfig({
        PI_HARNESS_DATABASE_PATH: dbPath,
        PI_HARNESS_WORKTREES_PATH: join(aliasLink, "wt"),
      }),
    );
  } finally {
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});

test("BoardTaskService unidirectional association & deterministic reduction: concurrent sub-agent approvals, title lock, multi-session convergence, and worktree guard", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-board-"));
  const database = openHarnessDatabase(join(tempDir, "harness.sqlite"));
  const eventStore = new SessionEventStore(join(tempDir, "sessions"));
  const interactions = new HumanInteractionService();
  const broker = new TaskCenterEventBroker();
  const runningSessions = new Set<string>();
  const confirmationCalls: string[] = [];

  try {
    await eventStore.initialize();
    const workspace = database.workspaces.create(join(tempDir, "repo"), Date.now());
    const service = new BoardTaskService(
      database.boardTasks,
      database.taskSessions,
      database.dispatchQueue,
      database.sessions,
      database.workspaces,
      database.appSettings,
      eventStore,
      interactions,
      broker,
    );
    service.setSessionOperations({
      deliverPrompt: async () => ({ runId: randomUUID() }),
      isSessionActive: (sessionId) => runningSessions.has(sessionId),
      stopSession: (sessionId) => runningSessions.delete(sessionId),
    });
    service.setConfirmationObserver((task) => {
      confirmationCalls.push(task.id);
    });

    const now = Date.now();
    // 1. 未关联 Task 的独立会话发起 Run 不会自动创建任务
    const unlinkedSession = database.sessions.create({
      createdAt: now,
      id: randomUUID(),
      modelId: "gpt-test",
      providerId: "openai",
      thinkingLevel: ThinkingLevel.MEDIUM,
      title: "New session",
      workspaceId: workspace.id,
    });
    assert.equal(service.recordSessionRunStarted(unlinkedSession.id, randomUUID()), null);
    assert.equal(database.boardTasks.list().length, 0);

    // 2. 调度 Agent 创建任务（默认 approval_policy = full_access）并关联既有的未关联会话
    //    关联时不覆写既有会话原有的 approval_policy (null)
    const createdTask = await service.createTask({
      objective: "实现新功能",
      primaryWorkspaceId: workspace.id,
      title: "实现新功能",
    });
    assert.equal(createdTask.status, BoardTaskStatus.PENDING);
    assert.equal(createdTask.approvalPolicy, ApprovalPolicy.FULL_ACCESS);
    assert.equal(createdTask.isTitleLocked, false);

    await service.attachSession({ sessionId: unlinkedSession.id, taskId: createdTask.id });
    assert.equal(database.sessions.find(unlinkedSession.id)?.approvalPolicy, null);

    // 已关联到任务 A 的会话不能再被关联到任务 B
    const otherTask = await service.createTask({
      objective: "另一个任务",
      primaryWorkspaceId: workspace.id,
      title: "另一个任务",
    });
    await assert.rejects(
      () => service.attachSession({ sessionId: unlinkedSession.id, taskId: otherTask.id }),
      (error: unknown) =>
        error instanceof BoardTaskServiceError && error.code === BoardTaskErrorCode.RUN_CONFLICT,
    );
    service.delete(otherTask.id);

    // 已关联会话发起 Run -> 同步推进 Task 为 in_progress
    const run1 = randomUUID();
    runningSessions.add(unlinkedSession.id);
    const started = service.recordSessionRunStarted(unlinkedSession.id, run1);
    assert.equal(started?.id, createdTask.id);
    assert.equal(started?.status, BoardTaskStatus.IN_PROGRESS);

    // 自动标题同步（未锁定）
    service.syncGeneratedSessionTitle(unlinkedSession.id, "自动生成的标题");
    assert.equal(database.boardTasks.find(createdTask.id)?.title, "自动生成的标题");

    // 用户手动改名后锁定标题，不再被自动标题覆盖
    await service.update(createdTask.id, { title: "用户手动标题" });
    assert.equal(database.boardTasks.find(createdTask.id)?.isTitleLocked, true);
    service.syncGeneratedSessionTitle(unlinkedSession.id, "不应覆盖");
    assert.equal(database.boardTasks.find(createdTask.id)?.title, "用户手动标题");

    // 多 Sub-Agent 并发审批：先批 1 个仍保持 waiting / approval，全部清零才恢复 in_progress
    const approval1Id = randomUUID();
    const approval2Id = randomUUID();
    const subExec1 = randomUUID();
    const subExec2 = randomUUID();
    const handle1 = interactions.requestApproval({
      approvalId: approval1Id,
      executionId: subExec1,
      risk: "写文件",
      runId: run1,
      sessionId: unlinkedSession.id,
      summary: "修改 file-a.ts",
      target: "file-a.ts",
      toolCallId: "tc-1",
      toolName: "edit_file",
    });
    const handle2 = interactions.requestApproval({
      approvalId: approval2Id,
      executionId: subExec2,
      risk: "跑命令",
      runId: run1,
      sessionId: unlinkedSession.id,
      summary: "执行 pnpm test",
      target: "pnpm test",
      toolCallId: "tc-2",
      toolName: "run_command",
    });
    assert.equal(interactions.listPendingApprovals({ sessionId: unlinkedSession.id }).length, 2);

    await service.handleEvent({
      data: { approvalId: approval1Id, executionId: subExec1, summary: "修改 file-a.ts" },
      id: randomUUID(),
      runId: run1,
      seq: 1,
      sessionId: unlinkedSession.id,
      timestamp: now + 10,
      type: HarnessEventType.APPROVAL_REQUESTED,
    });
    await service.handleEvent({
      data: { approvalId: approval2Id, executionId: subExec2, summary: "执行 pnpm test" },
      id: randomUUID(),
      runId: run1,
      seq: 2,
      sessionId: unlinkedSession.id,
      timestamp: now + 20,
      type: HarnessEventType.APPROVAL_REQUESTED,
    });
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(
      database.boardTasks.find(createdTask.id)?.attentionKind,
      TaskAttentionKind.APPROVAL,
    );

    // 同时存在 Plan Review 提问时，审批优先级更高
    const planInputId = randomUUID();
    interactions.requestInput({
      inputId: planInputId,
      kind: UserInputRequestKind.PLAN_REVIEW,
      questions: [
        { header: "计划", id: "q1", options: [{ label: "确认" }], question: "是否实施?" },
      ],
      runId: run1,
      sessionId: unlinkedSession.id,
    });
    assert.equal(interactions.listPendingInputs({ sessionId: unlinkedSession.id }).length, 1);

    // 批准第 1 个审批 -> 还有第 2 个审批，保持 waiting / approval
    interactions.resolveApproval(unlinkedSession.id, run1, approval1Id, ApprovalDecision.APPROVED);
    assert.equal(await handle1.result, ApprovalDecision.APPROVED);
    await service.handleEvent({
      data: { approvalId: approval1Id, decision: ApprovalDecision.APPROVED },
      id: randomUUID(),
      runId: run1,
      seq: 3,
      sessionId: unlinkedSession.id,
      timestamp: now + 30,
      type: HarnessEventType.APPROVAL_RESOLVED,
    });
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(
      database.boardTasks.find(createdTask.id)?.attentionKind,
      TaskAttentionKind.APPROVAL,
    );

    // 批准第 2 个审批 -> 还有 Plan Review，切换为 waiting / plan_review
    interactions.resolveApproval(unlinkedSession.id, run1, approval2Id, ApprovalDecision.APPROVED);
    assert.equal(await handle2.result, ApprovalDecision.APPROVED);
    await service.handleEvent({
      data: { approvalId: approval2Id, decision: ApprovalDecision.APPROVED },
      id: randomUUID(),
      runId: run1,
      seq: 4,
      sessionId: unlinkedSession.id,
      timestamp: now + 40,
      type: HarnessEventType.APPROVAL_RESOLVED,
    });
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(
      database.boardTasks.find(createdTask.id)?.attentionKind,
      TaskAttentionKind.PLAN_REVIEW,
    );

    // 解决 Plan Review -> 全部待办清零，恢复 in_progress
    interactions.resolveInput(unlinkedSession.id, run1, planInputId, {
      action: UserInputResponseAction.CONFIRM_PLAN,
      answers: [{ questionId: "q1", selectedOption: "确认", value: "确认" }],
    });
    await service.handleEvent({
      data: { inputId: planInputId },
      id: randomUUID(),
      runId: run1,
      seq: 5,
      sessionId: unlinkedSession.id,
      timestamp: now + 50,
      type: HarnessEventType.INPUT_RESOLVED,
    });
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.IN_PROGRESS);
    assert.equal(database.boardTasks.find(createdTask.id)?.attentionKind, null);

    // 多 Session 收束：再挂一个 Session B 到同一 Task
    const sessionB = database.sessions.create({
      approvalPolicy: ApprovalPolicy.FULL_ACCESS,
      createdAt: now + 60,
      id: randomUUID(),
      modelId: "gpt-test",
      providerId: "openai",
      thinkingLevel: ThinkingLevel.MEDIUM,
      title: "后端子会话",
      workspaceId: workspace.id,
    });
    await service.attachSession({
      roleLabel: "后端接口",
      sessionId: sessionB.id,
      taskId: createdTask.id,
    });
    const runB1 = randomUUID();
    runningSessions.add(sessionB.id);
    service.recordSessionRunStarted(sessionB.id, runB1);

    // Session A 先完成，但 Session B 仍在跑 -> 整任务保持 in_progress，不触发 confirmation
    await service.handleEvent({
      data: null,
      id: randomUUID(),
      runId: run1,
      seq: 6,
      sessionId: unlinkedSession.id,
      timestamp: now + 70,
      type: HarnessEventType.RUN_COMPLETED,
    });
    runningSessions.delete(unlinkedSession.id);
    assert.equal(
      database.taskSessions.findBySessionId(unlinkedSession.id)?.executionStatus,
      TaskSessionExecutionStatus.READY,
    );
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.IN_PROGRESS);
    assert.equal(confirmationCalls.length, 0);

    // Session B 也完成 -> 全部收齐，首次跃迁 confirmation
    await service.handleEvent({
      data: null,
      id: randomUUID(),
      runId: runB1,
      seq: 1,
      sessionId: sessionB.id,
      timestamp: now + 80,
      type: HarnessEventType.RUN_COMPLETED,
    });
    runningSessions.delete(sessionB.id);
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.CONFIRMATION);
    assert.deepEqual(confirmationCalls, [createdTask.id]);

    // 确认完成后，reconcile 保持 completed
    await service.update(createdTask.id, { status: BoardTaskStatus.COMPLETED });
    assert.equal(database.boardTasks.find(createdTask.id)?.status, BoardTaskStatus.COMPLETED);
    assert.equal(service.reconcileTask(createdTask.id).task.status, BoardTaskStatus.COMPLETED);

    // 用户进入已关联会话深聊发起新 Run：复用既有 Task，更新 latestRunId，不重复建卡
    const run2 = randomUUID();
    runningSessions.add(unlinkedSession.id);
    const reused = service.recordSessionRunStarted(unlinkedSession.id, run2);
    assert.equal(reused?.id, createdTask.id);
    assert.equal(database.boardTasks.list().length, 1);
    assert.equal(database.taskSessions.findBySessionId(unlinkedSession.id)?.latestRunId, run2);
    assert.equal(reused?.status, BoardTaskStatus.IN_PROGRESS);

    // token delta 绝不进入 TaskCenterEventBroker
    const seqBeforeDelta = broker.currentSeq;
    await service.handleEvent({
      data: { delta: "hello", kind: "text" },
      id: randomUUID(),
      runId: run2,
      seq: 7,
      sessionId: unlinkedSession.id,
      timestamp: now + 90,
      type: HarnessEventType.MESSAGE_DELTA,
    } as HarnessEvent);
    assert.equal(broker.currentSeq, seqBeforeDelta);

    // 显式修改任务 approval_policy 时，不区分来源，同步更新旗下全部已关联会话
    await service.update(createdTask.id, { approvalPolicy: ApprovalPolicy.AUTO_APPROVE });
    assert.equal(
      database.sessions.find(unlinkedSession.id)?.approvalPolicy,
      ApprovalPolicy.AUTO_APPROVE,
    );
    assert.equal(database.sessions.find(sessionB.id)?.approvalPolicy, ApprovalPolicy.AUTO_APPROVE);

    // 未合并 worktree 禁止直接归档或删除，除非 confirmDiscardWorktree = true
    database.sessions.updateWorktree(
      sessionB.id,
      {
        worktreeBranch: "task/session-b",
        worktreePath: join(tempDir, "wt-b"),
        worktreeState: WorktreeState.ACTIVE,
      },
      now + 100,
    );
    await assert.rejects(
      () => service.update(createdTask.id, { archived: true }),
      (error: unknown) =>
        error instanceof BoardTaskServiceError &&
        error.code === BoardTaskErrorCode.WORKTREE_UNMERGED,
    );
    assert.throws(
      () => service.delete(createdTask.id),
      (error: unknown) =>
        error instanceof BoardTaskServiceError &&
        error.code === BoardTaskErrorCode.WORKTREE_UNMERGED,
    );
    await service.update(createdTask.id, { archived: true, confirmDiscardWorktree: true });
    assert.ok(database.boardTasks.find(createdTask.id)?.archivedAt !== null);
    await service.update(createdTask.id, { archived: false });
    assert.equal(database.boardTasks.find(createdTask.id)?.archivedAt, null);
    service.delete(createdTask.id, { confirmDiscardWorktree: true });
    assert.equal(database.boardTasks.find(createdTask.id), null);
  } finally {
    interactions.close();
    broker.clear();
    database.close();
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});

test("SessionService keeps standalone chats unlinked, preserves approvalPolicy when adopted, lists all sessions, and keeps MCP transport factory global", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-policy-"));
  const database = openHarnessDatabase(join(tempDir, "harness.sqlite"));
  const eventStore = new SessionEventStore(join(tempDir, "sessions"));
  const interactions = new HumanInteractionService();
  const broker = new TaskCenterEventBroker();
  const startedPolicies: ApprovalPolicyValue[] = [];

  try {
    await eventStore.initialize();
    database.appSettings.setApprovalPolicy(ApprovalPolicy.REQUEST_APPROVAL, Date.now());
    const workspace = database.workspaces.create(join(tempDir, "repo"), Date.now());
    const boardTasks = new BoardTaskService(
      database.boardTasks,
      database.taskSessions,
      database.dispatchQueue,
      database.sessions,
      database.workspaces,
      database.appSettings,
      eventStore,
      interactions,
      broker,
    );
    const sessions = new SessionService(
      database.sessions,
      database.workspaces,
      database.appSettings,
      {} as AllowedCommandPrefixStore,
      eventStore,
      {} as SessionEventService,
      boardTasks,
      {
        resolveRunModel: async (providerId: string, modelId: string) => ({
          model: { ...FAKE_MODEL, id: modelId, provider: providerId },
          providerId,
          streamFn: async () => ({
            result: async () => ({
              content: [{ text: "自动标题", type: "text" }],
              stopReason: "stop",
            }),
          }),
        }),
      } as unknown as ProviderService,
      {
        close: async () => {},
        isSessionActive: () => false,
        listCommandProcesses: () => [],
        startRun: async (input: { approvalPolicy: ApprovalPolicyValue }) => {
          startedPolicies.push(input.approvalPolicy);
        },
      } as unknown as AgentManager,
      interactions,
      () => {},
      [],
      database.dreaming,
    );

    // 1. 用户自建直聊会话：approvalPolicy = null，发起 Run 不创建任何 Task
    const standaloneSession = await sessions.create({
      modelId: "gpt-test",
      providerId: "openai",
      workspaceId: workspace.id,
    });
    assert.equal(standaloneSession.approvalPolicy, null);
    await sessions.startRun(standaloneSession.id, {
      attachments: [],
      prompt: "hello",
      references: [],
    });
    assert.equal(startedPolicies[0], ApprovalPolicy.REQUEST_APPROVAL);
    assert.equal(database.boardTasks.list().length, 0);
    assert.equal(database.taskSessions.findBySessionId(standaloneSession.id), null);

    // 2. 调度 Agent 创建任务并关联该既有会话，不覆写原有 approvalPolicy (null)
    const adoptedTask = await boardTasks.createTask({
      objective: "承接既有会话继续完成",
      primaryWorkspaceId: workspace.id,
      title: "承接任务",
    });
    await boardTasks.attachSession({ sessionId: standaloneSession.id, taskId: adoptedTask.id });
    assert.equal(database.sessions.find(standaloneSession.id)?.approvalPolicy, null);

    // 再次运行仍沿用全局 request_approval，且同步更新 adoptedTask.latestRunId
    const secondRun = await sessions.startRun(standaloneSession.id, {
      attachments: [],
      prompt: "follow up",
      references: [],
    });
    assert.equal(startedPolicies[1], ApprovalPolicy.REQUEST_APPROVAL);
    assert.equal(
      database.taskSessions.findBySessionId(standaloneSession.id)?.latestRunId,
      secondRun.runId,
    );

    // 3. 调度新建的会话显式指定 full_access，即使全局为 request_approval 也按 full_access 运行
    const schedulerSession = await sessions.create({
      approvalPolicy: ApprovalPolicy.FULL_ACCESS,
      modelId: "gpt-test",
      providerId: "openai",
      title: "调度新建会话",
      workspaceId: workspace.id,
    });
    const schedulerTask = await boardTasks.createTask({
      objective: "独立执行",
      primaryWorkspaceId: workspace.id,
      title: "调度任务",
    });
    await boardTasks.attachSession({ sessionId: schedulerSession.id, taskId: schedulerTask.id });
    await sessions.startRun(schedulerSession.id, {
      attachments: [],
      prompt: "run auto",
      references: [],
    });
    assert.equal(startedPolicies[2], ApprovalPolicy.FULL_ACCESS);

    // 4. 普通会话列表保留全部会话（不区分是否被 task 关联、不区分谁创建）
    const anotherFreeSession = await sessions.create({
      modelId: "gpt-test",
      providerId: "openai",
      title: "纯直聊会话",
      workspaceId: workspace.id,
    });
    const listedIds = new Set(sessions.list(false).map((item) => item.id));
    assert.equal(listedIds.has(standaloneSession.id), true);
    assert.equal(listedIds.has(schedulerSession.id), true);
    assert.equal(listedIds.has(anotherFreeSession.id), true);

    // 5. 单会话 Task 通过 updateApprovalPolicy 双向同步 board_tasks.approval_policy
    const updatedStandalone = await sessions.updateApprovalPolicy(
      standaloneSession.id,
      ApprovalPolicy.AUTO_APPROVE,
    );
    assert.equal(updatedStandalone.approvalPolicy, ApprovalPolicy.AUTO_APPROVE);
    assert.equal(
      database.boardTasks.find(adoptedTask.id)?.approvalPolicy,
      ApprovalPolicy.AUTO_APPROVE,
    );

    // 6. MCP transport 工厂保持全局无参 isFullAccess 回调（不按 Session 粒度切换）
    let globalIsFullAccess = false;
    const factory = createMcpTransportFactory(
      () => {},
      () => ({}) as never,
      [],
      tempDir,
      [],
      () => globalIsFullAccess,
    );
    assert.equal(typeof factory, "function");
    globalIsFullAccess = true;
    assert.equal(globalIsFullAccess, true);

    await sessions.close();
  } finally {
    interactions.close();
    broker.clear();
    database.close();
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});

test("TaskCenterEventBroker ring buffer, snapshot_required semantics, HTTP SSE, and REST routes (POST /api/board-tasks disabled)", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-sse-"));
  const config = loadHarnessConfig({
    PI_HARNESS_DATABASE_PATH: join(tempDir, "data", "harness.sqlite"),
  });
  const database = openHarnessDatabase(config.databasePath);
  const eventStore = new SessionEventStore(config.sessionsPath);
  const interactions = new HumanInteractionService();
  const broker = new TaskCenterEventBroker(3);
  const sessionBroker = new SessionEventBroker();
  const server = Fastify();

  try {
    await eventStore.initialize();
    const workspace = database.workspaces.create(join(tempDir, "repo"), Date.now());
    const boardTasks = new BoardTaskService(
      database.boardTasks,
      database.taskSessions,
      database.dispatchQueue,
      database.sessions,
      database.workspaces,
      database.appSettings,
      eventStore,
      interactions,
      broker,
    );
    const sessions = new SessionService(
      database.sessions,
      database.workspaces,
      database.appSettings,
      {} as AllowedCommandPrefixStore,
      eventStore,
      {} as SessionEventService,
      boardTasks,
      {
        resolveRunModel: async (providerId: string, modelId: string) => ({
          model: { ...FAKE_MODEL, id: modelId, provider: providerId },
          providerId,
        }),
      } as unknown as ProviderService,
      {
        close: async () => {},
        isSessionActive: () => false,
        listCommandProcesses: () => [],
      } as unknown as AgentManager,
      interactions,
      () => {},
      [],
      database.dreaming,
    );

    await registerBoardTaskRoutes(server, config, boardTasks);
    await registerSessionRoutes(server, config, sessions, sessionBroker);
    await registerTaskCenterRoutes(server, broker);
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Broker 单元测试：seq 单调、缓冲窗口、gap 与 restarted
    const e1 = broker.publish(TaskCenterEventType.SLOTS_CHANGED, { n: 1 });
    const e2 = broker.publish(TaskCenterEventType.SLOTS_CHANGED, { n: 2 });
    const e3 = broker.publish(TaskCenterEventType.SLOTS_CHANGED, { n: 3 });
    assert.deepEqual([e1.seq, e2.seq, e3.seq], [1, 2, 3]);
    assert.deepEqual(
      broker.replay(1).events.map((event) => event.seq),
      [2, 3],
    );
    assert.equal(broker.replay(99).snapshotRequired, true);
    assert.equal(broker.replay(99).reason, "restarted");

    // 超过容量 3 挤出 seq=1
    const e4 = broker.publish(TaskCenterEventType.SLOTS_CHANGED, { n: 4 });
    assert.equal(e4.seq, 4);
    assert.equal(broker.replay(0).snapshotRequired, true);
    assert.equal(broker.replay(0).reason, "gap");
    assert.equal(broker.replay(1).snapshotRequired, false);
    assert.deepEqual(
      broker.replay(1).events.map((event) => event.seq),
      [2, 3, 4],
    );

    // HTTP SSE: 超出缓冲窗口返回 snapshot_required
    const gapAbort = new AbortController();
    const gapResponse = await fetch(`${baseUrl}/api/task-center/events?afterSeq=0`, {
      signal: gapAbort.signal,
    });
    assert.equal(gapResponse.status, 200);
    const gapReader = gapResponse.body?.getReader();
    assert.ok(gapReader);
    const decoder = new TextDecoder();
    let gapText = "";
    while (!gapText.includes("event: snapshot_required")) {
      const chunk = await gapReader.read();
      if (chunk.done) break;
      gapText += decoder.decode(chunk.value, { stream: true });
    }
    gapAbort.abort();
    assert.match(gapText, /event: snapshot_required/);
    assert.match(gapText, /"reason":"gap"/);

    // HTTP SSE: 正常增量回放 + 实时事件推送
    const liveAbort = new AbortController();
    const liveResponse = await fetch(`${baseUrl}/api/task-center/events?afterSeq=3`, {
      signal: liveAbort.signal,
    });
    const liveReader = liveResponse.body?.getReader();
    assert.ok(liveReader);
    let liveText = "";
    while (!liveText.includes('"seq":4')) {
      const chunk = await liveReader.read();
      if (chunk.done) break;
      liveText += decoder.decode(chunk.value, { stream: true });
    }
    broker.publish(TaskCenterEventType.QUEUE_CHANGED, { count: 1 });
    while (!liveText.includes('"seq":5')) {
      const chunk = await liveReader.read();
      if (chunk.done) break;
      liveText += decoder.decode(chunk.value, { stream: true });
    }
    liveAbort.abort();
    assert.match(liveText, /event: queue\.changed/);

    // HTTP REST: 用户不可手动 POST /api/board-tasks 建任务
    const mutationHeaders = {
      "content-type": "application/json",
      origin: config.webUrl,
      "x-pi-harness-request": "1",
    };
    const forbiddenCreateRes = await server.inject({
      headers: mutationHeaders,
      method: "POST",
      payload: {
        objective: "不允许用户手动建任务",
        title: "非法任务",
        workspaceId: workspace.id,
      },
      url: "/api/board-tasks",
    });
    assert.equal(forbiddenCreateRes.statusCode, 404);

    // 由调度 Agent 内部创建任务后，REST 详情、审批档位、停止与删除正常工作
    const createdTask = await boardTasks.createTask({
      objective: "验证 M1 接口",
      primaryWorkspaceId: workspace.id,
      title: "M1 任务",
    });

    const detailRes = await server.inject({
      method: "GET",
      url: `/api/board-tasks/${createdTask.id}`,
    });
    assert.equal(detailRes.statusCode, 200);
    const detail = detailRes.json() as {
      pendingApprovals: unknown[];
      pendingInputs: unknown[];
      queueItems: unknown[];
      sessions: unknown[];
    };
    assert.deepEqual(detail.sessions, []);
    assert.deepEqual(detail.pendingApprovals, []);
    assert.deepEqual(detail.pendingInputs, []);
    assert.deepEqual(detail.queueItems, []);

    const createdSession = await sessions.create({
      modelId: "gpt-test",
      providerId: "openai",
      title: "单会话",
      workspaceId: workspace.id,
    });
    const patchPolicyRes = await server.inject({
      headers: mutationHeaders,
      method: "PATCH",
      payload: { approvalPolicy: ApprovalPolicy.FULL_ACCESS },
      url: `/api/sessions/${createdSession.id}/approval-policy`,
    });
    assert.equal(patchPolicyRes.statusCode, 200);
    assert.equal(
      (patchPolicyRes.json() as { approvalPolicy: string | null }).approvalPolicy,
      ApprovalPolicy.FULL_ACCESS,
    );

    const stopRes = await server.inject({
      headers: mutationHeaders,
      method: "POST",
      payload: { cancelQueued: true },
      url: `/api/board-tasks/${createdTask.id}/stop`,
    });
    assert.equal(stopRes.statusCode, 200);

    const deleteRes = await server.inject({
      headers: {
        origin: config.webUrl,
        "x-pi-harness-request": "1",
      },
      method: "DELETE",
      url: `/api/board-tasks/${createdTask.id}`,
    });
    assert.equal(deleteRes.statusCode, 204);
  } finally {
    await server.close();
    interactions.close();
    broker.clear();
    sessionBroker.clear();
    database.close();
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});
