import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  type AgentManager,
  ContextCompactionReason,
  ContextCompactionStrategy,
  type HarnessEvent,
  HarnessEventType,
  PlanStepStatus,
  RunMode,
  TodoStatus,
  UserContextReferenceKind,
} from "@pi-harness/agent-runtime";
import { MemoryEvidenceStatus } from "@pi-harness/memory";
import type { Api, Model } from "@pi-harness/providers";
import type { AllowedCommandPrefixStore } from "../storage/allowed-command-prefix-store.js";
import { openHarnessDatabase } from "../storage/database.js";
import { SessionEventStore } from "../storage/session-event-store.js";
import type { BoardTaskService } from "./board-task-service.js";
import type { HumanInteractionService } from "./human-interaction-service.js";
import type { ProviderService } from "./provider-service.js";
import type { SessionEventService } from "./session-event-service.js";
import { SessionService, SessionServiceError } from "./session-service.js";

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

function createStubProviders(): ProviderService {
  return {
    resolveRunModel: async (providerId: string, modelId: string) => ({
      model: { ...FAKE_MODEL, id: modelId, provider: providerId },
      providerId,
    }),
  } as unknown as ProviderService;
}

function createStubAgents(): AgentManager {
  return {
    isSessionActive: () => false,
    listCommandProcesses: () => [],
  } as unknown as AgentManager;
}

function createHarness(tempDir: string) {
  const database = openHarnessDatabase(join(tempDir, "harness.sqlite"));
  const eventStore = new SessionEventStore(join(tempDir, "sessions"));
  const service = new SessionService(
    database.sessions,
    database.workspaces,
    database.appSettings,
    {} as AllowedCommandPrefixStore,
    eventStore,
    {} as SessionEventService,
    {} as BoardTaskService,
    createStubProviders(),
    createStubAgents(),
    {} as HumanInteractionService,
    () => {},
    [],
    database.dreaming,
  );
  return { database, eventStore, service };
}

function makeUserMessage(
  prompt: string,
  options?: {
    attachments?: Array<{ mimeType: string; name: string; size: number }>;
    mode?: RunMode;
    references?: Array<{ kind: UserContextReferenceKind; path: string }>;
  },
) {
  return {
    ...(options?.attachments ? { attachments: options.attachments } : {}),
    content: [{ text: prompt, type: "text" }],
    ...(options?.references ? { contextReferences: options.references } : {}),
    displayText: prompt,
    ...(options?.mode ? { mode: options.mode } : {}),
    role: "user",
    timestamp: Date.now(),
  };
}

function makeAssistantMessage(text: string, totalTokens: number, costTotal: number) {
  return {
    content: [{ text, type: "text" }],
    model: "gpt-test",
    provider: "openai",
    role: "assistant",
    stopReason: "stop",
    timestamp: Date.now(),
    usage: {
      cacheRead: 0,
      cacheWrite: 0,
      cost: {
        cacheRead: 0,
        cacheWrite: 0,
        input: costTotal / 2,
        output: costTotal / 2,
        total: costTotal,
      },
      input: Math.floor(totalTokens / 2),
      output: totalTokens - Math.floor(totalTokens / 2),
      totalTokens,
    },
  };
}

test("SessionService.fork end-to-end: JSONL isolation, checkpoint/state recovery, provisional memories, usage dedup, and rollback", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-fork-"));
  const { database, eventStore, service } = createHarness(tempDir);
  try {
    await eventStore.initialize();

    const workspace = database.workspaces.create(join(tempDir, "workspace"), Date.now());
    const sourceSession = await service.create({
      modelId: "gpt-test",
      providerId: "openai",
      title: "排查内存泄漏",
      workspaceId: workspace.id,
    });

    const run1 = randomUUID();
    const run2 = randomUUID();
    const now = Date.now();
    const sourceEvents: HarnessEvent[] = [
      {
        data: { modelId: "gpt-test", providerId: "openai" },
        id: randomUUID(),
        runId: run1,
        seq: 1,
        sessionId: sourceSession.id,
        timestamp: now - 10_000,
        type: HarnessEventType.RUN_STARTED,
      },
      {
        data: makeUserMessage("第一轮排查"),
        id: randomUUID(),
        runId: run1,
        seq: 2,
        sessionId: sourceSession.id,
        timestamp: now - 9_500,
        type: HarnessEventType.MESSAGE_COMPLETED,
      },
      {
        data: {
          explanation: "排查计划",
          plan: [{ status: PlanStepStatus.COMPLETED, step: "收集堆快照" }],
          updatedAt: now - 9_200,
        },
        id: randomUUID(),
        runId: run1,
        seq: 3,
        sessionId: sourceSession.id,
        timestamp: now - 9_200,
        type: HarnessEventType.PLAN_UPDATED,
      },
      {
        data: {
          todos: [{ content: "检查事件监听器", id: "todo-1", status: TodoStatus.IN_PROGRESS }],
          updatedAt: now - 9_100,
        },
        id: randomUUID(),
        runId: run1,
        seq: 4,
        sessionId: sourceSession.id,
        timestamp: now - 9_100,
        type: HarnessEventType.TODO_UPDATED,
      },
      {
        data: makeAssistantMessage("第一轮结论", 200, 0.2),
        id: randomUUID(),
        runId: run1,
        seq: 5,
        sessionId: sourceSession.id,
        timestamp: now - 9_000,
        type: HarnessEventType.MESSAGE_COMPLETED,
      },
      {
        data: {
          afterTokens: 100,
          beforeTokens: 1000,
          checkpoint: {
            blockers: [],
            completed: ["收集堆快照"],
            constraints: [],
            decisions: [],
            nextAction: "检查事件监听器",
            objective: "第一轮摘要",
            pending: [],
          },
          compactedMessageCount: 2,
          compactionId: "cmp-1",
          compactionReason: ContextCompactionReason.THRESHOLD,
          compactionStrategy: ContextCompactionStrategy.MODEL,
          compactionUsage: {
            cacheRead: 0,
            cacheWrite: 0,
            cost: { cacheRead: 0, cacheWrite: 0, input: 0.05, output: 0.05, total: 0.1 },
            input: 50,
            output: 50,
            totalTokens: 100,
          },
          sourceMessageCount: 2,
        },
        id: randomUUID(),
        runId: run1,
        seq: 6,
        sessionId: sourceSession.id,
        timestamp: now - 8_900,
        type: HarnessEventType.CONTEXT_COMPACTED,
      },
      {
        data: {},
        id: randomUUID(),
        runId: run1,
        seq: 7,
        sessionId: sourceSession.id,
        timestamp: now - 8_800,
        type: HarnessEventType.RUN_COMPLETED,
      },
      {
        data: { sourceEventSeq: 6 },
        id: randomUUID(),
        seq: 8,
        sessionId: sourceSession.id,
        timestamp: now - 8_700,
        type: HarnessEventType.CONTEXT_CHECKPOINT_RESTORED,
      },
      {
        data: { modelId: "gpt-test", providerId: "openai" },
        id: randomUUID(),
        runId: run2,
        seq: 9,
        sessionId: sourceSession.id,
        timestamp: now - 5_000,
        type: HarnessEventType.RUN_STARTED,
      },
      {
        data: makeUserMessage("第二轮继续", {
          attachments: [{ mimeType: "text/plain", name: "heap.log", size: 512 }],
          mode: RunMode.PLAN,
          references: [{ kind: UserContextReferenceKind.FILE, path: "src/leak.ts" }],
        }),
        id: randomUUID(),
        runId: run2,
        seq: 10,
        sessionId: sourceSession.id,
        timestamp: now - 4_500,
        type: HarnessEventType.MESSAGE_COMPLETED,
      },
      {
        data: makeAssistantMessage("第二轮结论", 300, 0.3),
        id: randomUUID(),
        runId: run2,
        seq: 11,
        sessionId: sourceSession.id,
        timestamp: now - 4_000,
        type: HarnessEventType.MESSAGE_COMPLETED,
      },
      {
        data: {},
        id: randomUUID(),
        runId: run2,
        seq: 12,
        sessionId: sourceSession.id,
        timestamp: now - 3_900,
        type: HarnessEventType.RUN_COMPLETED,
      },
    ];
    for (const event of sourceEvents) {
      await eventStore.append(event);
    }
    database.sessions.updateIndex(sourceSession.id, 12, now);

    // 写入两条暂存记忆：分别归属 run1 与 run2
    database.dreaming.createProvisionalMemory({
      applicability: "排查内存",
      content: "第一轮发现 SSE listener 未释放",
      evidenceStatus: MemoryEvidenceStatus.PRACTICED,
      id: randomUUID(),
      normalizedContent: "第一轮发现 sse listener 未释放",
      now: now - 8_950,
      runId: run1,
      sessionId: sourceSession.id,
      workspaceId: workspace.id,
    });
    database.dreaming.createProvisionalMemory({
      applicability: "排查内存",
      content: "第二轮发现缓存未设上限",
      evidenceStatus: MemoryEvidenceStatus.PRACTICED,
      id: randomUUID(),
      normalizedContent: "第二轮发现缓存未设上限",
      now: now - 4_100,
      runId: run2,
      sessionId: sourceSession.id,
      workspaceId: workspace.id,
    });

    const sourceJsonlBefore = await readFile(
      join(tempDir, "sessions", `${sourceSession.id}.jsonl`),
      "utf8",
    );
    const usageBefore = await service.getUsageStatistics(AbortSignal.timeout(10_000));
    assert.equal(usageBefore.length, 1);
    assert.equal(usageBefore[0]?.requests, 3); // 2 assistant replies + 1 compactionUsage
    assert.equal(usageBefore[0]?.totalTokens, 600);

    // 1. 整段分叉
    const fullFork = await service.fork(sourceSession.id, {});
    assert.equal(fullFork.session.title, "分叉 · 排查内存泄漏");
    assert.equal(fullFork.session.forkedFromSessionId, sourceSession.id);
    assert.equal(fullFork.session.forkedFromSessionTitle, "排查内存泄漏");
    assert.equal(fullFork.session.forkedFromEventSeq, 12);
    assert.equal(fullFork.session.workspaceId, workspace.id);
    assert.equal(fullFork.session.lastSeq, 12);
    assert.equal(fullFork.prefill, undefined);

    // 对分叉会话再次分叉：标题名保持不变，不叠加前缀
    const forkOfFork = await service.fork(fullFork.session.id, {});
    assert.equal(forkOfFork.session.title, "分叉 · 排查内存泄漏");
    assert.equal(forkOfFork.session.forkedFromSessionId, fullFork.session.id);
    assert.equal(forkOfFork.session.forkedFromSessionTitle, "分叉 · 排查内存泄漏");

    // 模拟重启：用全新 SessionEventStore 从磁盘恢复分叉会话
    const restartedStore = new SessionEventStore(join(tempDir, "sessions"));
    const restoredFull = await restartedStore.load(fullFork.session.id);
    assert.equal(restoredFull.messages.length, 4);
    assert.equal(restoredFull.plan?.explanation, "排查计划");
    assert.equal(restoredFull.todos?.todos.length, 1);
    assert.equal(restoredFull.contextCheckpoint?.checkpoint.objective, "第一轮摘要");
    assert.equal(restoredFull.contextCheckpointEventSeq, 6);
    assert.equal(
      (restoredFull.events[4]?.data as { usage?: { totalTokens?: number } })?.usage?.totalTokens,
      200,
    );

    // 整段分叉应继承 run1 + run2 两条暂存记忆，且不登记 dreaming_runs
    const fullSnapshotMemories = database.dreaming.captureSnapshot(
      workspace.id,
      fullFork.session.id,
    );
    assert.equal(fullSnapshotMemories.provisionalMemories?.length, 2);
    assert.equal(database.dreaming.findRun(run1), null);
    assert.equal(database.dreaming.findRun(run2), null);

    // 2. 节点分叉（对第 2 轮 User 消息改词重发）
    const userFork = await service.fork(sourceSession.id, {
      includeTargetEvent: false,
      modelId: "gpt-other",
      upToEventSeq: 10,
    });
    assert.equal(userFork.session.modelId, "gpt-other");
    assert.equal(userFork.session.forkedFromEventSeq, 10);
    assert.deepEqual(userFork.prefill, {
      hadAttachments: true,
      mode: RunMode.PLAN,
      prompt: "第二轮继续",
      references: [{ kind: UserContextReferenceKind.FILE, path: "src/leak.ts" }],
    });
    // 只继承 run1 的暂存记忆，绝不泄漏 run2
    const userForkMemories = database.dreaming.captureSnapshot(workspace.id, userFork.session.id);
    assert.equal(userForkMemories.provisionalMemories?.length, 1);
    assert.equal(
      userForkMemories.provisionalMemories?.[0]?.content,
      "第一轮发现 SSE listener 未释放",
    );

    // 3. 全局 Usage 防双算验证（分叉两次后全局统计应与分叉前完全一致，包含 compactionUsage 不双算）
    const usageAfterForks = await service.getUsageStatistics(AbortSignal.timeout(10_000));
    assert.equal(usageAfterForks.length, 1);
    assert.equal(usageAfterForks[0]?.requests, 3);
    assert.equal(usageAfterForks[0]?.totalTokens, 600);

    // 在分叉会话里真实跑一条新 Run 后，全局 Usage 只增量累加新 Run
    const runNew = randomUUID();
    await eventStore.append({
      data: { modelId: "gpt-test", providerId: "openai" },
      id: randomUUID(),
      runId: runNew,
      seq: 13,
      sessionId: fullFork.session.id,
      timestamp: now,
      type: HarnessEventType.RUN_STARTED,
    });
    await eventStore.append({
      data: makeAssistantMessage("分叉后新答复", 111, 0.11),
      id: randomUUID(),
      runId: runNew,
      seq: 14,
      sessionId: fullFork.session.id,
      timestamp: now + 10,
      type: HarnessEventType.MESSAGE_COMPLETED,
    });
    const usageAfterNewRun = await service.getUsageStatistics(AbortSignal.timeout(10_000));
    assert.equal(usageAfterNewRun[0]?.requests, 4);
    assert.equal(usageAfterNewRun[0]?.totalTokens, 711);

    // 原会话 JSONL 零改动
    const sourceJsonlAfter = await readFile(
      join(tempDir, "sessions", `${sourceSession.id}.jsonl`),
      "utf8",
    );
    assert.equal(sourceJsonlAfter, sourceJsonlBefore);

    // 4. 原会话运行中时：拒绝整段分叉，但允许对已完成的历史 Run 1 分叉
    const run3 = randomUUID();
    await eventStore.append({
      data: { modelId: "gpt-test", providerId: "openai" },
      id: randomUUID(),
      runId: run3,
      seq: 13,
      sessionId: sourceSession.id,
      timestamp: now + 100,
      type: HarnessEventType.RUN_STARTED,
    });
    await eventStore.append({
      data: makeUserMessage("第三轮运行中"),
      id: randomUUID(),
      runId: run3,
      seq: 14,
      sessionId: sourceSession.id,
      timestamp: now + 110,
      type: HarnessEventType.MESSAGE_COMPLETED,
    });
    await assert.rejects(
      () => service.fork(sourceSession.id, {}),
      (error: unknown) =>
        error instanceof SessionServiceError && error.code === "SESSION_FORK_TARGET_INVALID",
    );
    const historicalWhileRunning = await service.fork(sourceSession.id, {
      includeTargetEvent: true,
      upToEventSeq: 7,
    });
    assert.equal(historicalWhileRunning.session.lastSeq, 7);

    // 5. SQLite 写入失败时自动清理刚创建的孤儿 JSONL 文件
    const filesBeforeFailure = new Set(await readdir(join(tempDir, "sessions")));
    const originalCreate = database.sessions.create.bind(database.sessions);
    database.sessions.create = () => {
      throw new Error("Simulated SQLite failure");
    };
    try {
      await assert.rejects(
        () =>
          service.fork(sourceSession.id, {
            includeTargetEvent: true,
            upToEventSeq: 7,
          }),
        /Simulated SQLite failure/,
      );
    } finally {
      database.sessions.create = originalCreate;
    }
    const filesAfterFailure = new Set(await readdir(join(tempDir, "sessions")));
    assert.deepEqual(filesAfterFailure, filesBeforeFailure);

    // 6. 删除原会话后，分叉会话完全解耦且来源标题安全降级为 null
    database.sessions.delete(sourceSession.id);
    const detached = database.sessions.find(fullFork.session.id);
    assert.ok(detached);
    assert.equal(detached.forkedFromSessionId, sourceSession.id);
    assert.equal(detached.forkedFromSessionTitle, null);
    const detachedSnapshot = await service.getSnapshot(fullFork.session.id);
    assert.equal(detachedSnapshot.events.length, 14);
  } finally {
    database.close();
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});
