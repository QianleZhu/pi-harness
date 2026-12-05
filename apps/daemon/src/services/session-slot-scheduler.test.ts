import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ApprovalDecision,
  type HarnessEvent,
  HarnessEventType,
  type QueuedRunInput,
  type RunUserInput,
  UserInputResponseAction,
} from "@pi-harness/agent-runtime";
import { ThinkingLevel } from "@pi-harness/agent-runtime/thinking-level";
import Fastify from "fastify";
import { loadHarnessConfig } from "../config/index.js";
import { registerDispatchQueueRoutes } from "../routes/dispatch-queue-routes.js";
import { registerSessionRoutes } from "../routes/session-routes.js";
import {
  BoardTaskStatus,
  DispatchDeliveryMode,
  DispatchPauseReason,
  DispatchQueueStatus,
  DispatchQueueSubmitAction,
  DispatchSource,
  SessionRunDispatchStatus,
  TaskCenterErrorCode,
  TaskReportOutcome,
} from "../schemas/board-task.js";
import { SessionEventBroker } from "../sse/session-event-broker.js";
import { TaskCenterEventBroker } from "../sse/task-center-event-broker.js";
import { openHarnessDatabase } from "../storage/database.js";
import { SessionEventStore } from "../storage/session-event-store.js";
import { BoardTaskService } from "./board-task-service.js";
import {
  HumanInteractionErrorCode,
  HumanInteractionService,
  HumanInteractionServiceError,
} from "./human-interaction-service.js";
import type { SessionService } from "./session-service.js";
import {
  DispatchQueueServiceError,
  SessionSlotScheduler,
  type SlotSchedulerSessionOperations,
} from "./session-slot-scheduler.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeInput(prompt: string, attachments: RunUserInput["attachments"] = []): RunUserInput {
  return { attachments, prompt, references: [] };
}

interface ActiveFakeRun {
  input: RunUserInput;
  runId: string;
  sessionId: string;
}

async function createSchedulerHarness(
  options: {
    approvalTimeoutMs?: number;
    inputTimeoutMs?: number;
    maxConcurrentTasks?: number;
  } = {},
) {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-task-slot-"));
  const dbPath = join(tempDir, "harness.sqlite");
  const sessionsDir = join(tempDir, "sessions");
  const workspaceDir = join(tempDir, "repo");
  await mkdir(sessionsDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  const database = openHarnessDatabase(dbPath);
  const now = Date.now();
  database.appSettings.setTaskCenterMaxConcurrentTasks(options.maxConcurrentTasks ?? 2, now);

  const workspace = database.workspaces.create(workspaceDir, now);
  const workspaceId = workspace.id;

  const eventStore = new SessionEventStore(sessionsDir);
  await eventStore.initialize();
  const broker = new TaskCenterEventBroker();
  const interactions = new HumanInteractionService({
    ...(options.approvalTimeoutMs === undefined
      ? {}
      : { approvalTimeoutMs: options.approvalTimeoutMs }),
    ...(options.inputTimeoutMs === undefined ? {} : { inputTimeoutMs: options.inputTimeoutMs }),
  });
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

  const activeRuns = new Map<string, ActiveFakeRun>();
  const startedRuns: ActiveFakeRun[] = [];
  const followUps: Array<{ input: RunUserInput; runId: string; sessionId: string }> = [];
  const steers: Array<{ input: RunUserInput; runId: string; sessionId: string }> = [];
  const backgroundErrors: unknown[] = [];
  let nextStartRunError: Error | null = null;

  const sessionOps: SlotSchedulerSessionOperations = {
    followUpRun: async (sessionId, runId, input): Promise<QueuedRunInput> => {
      followUps.push({ input, runId, sessionId });
      return {
        attachments: input.attachments.map(({ mimeType, name, size }) => ({
          mimeType,
          name,
          size,
        })),
        createdAt: Date.now(),
        id: randomUUID(),
        prompt: input.prompt,
        references: [...input.references],
      };
    },
    getActiveRunId: (sessionId) => activeRuns.get(sessionId)?.runId ?? null,
    isSessionActive: (sessionId) => activeRuns.has(sessionId),
    startRun: async (sessionId, input) => {
      if (nextStartRunError) {
        const error = nextStartRunError;
        nextStartRunError = null;
        throw error;
      }
      const session = database.sessions.find(sessionId);
      assert.ok(session, `session ${sessionId} must exist`);
      const runId = randomUUID();
      const record: ActiveFakeRun = { input, runId, sessionId };
      activeRuns.set(sessionId, record);
      startedRuns.push(record);
      boardTasks.recordSessionRunStarted(sessionId, runId);
      return { runId, title: session.title };
    },
    steerRun: async (sessionId, runId, input) => {
      steers.push({ input, runId, sessionId });
    },
  };

  let activeScheduler: SessionSlotScheduler | null = null;
  boardTasks.setSessionOperations({
    deliverPrompt: async (input) => {
      assert.ok(activeScheduler, "active scheduler must be initialized");
      const result = await activeScheduler.enqueueOrDeliver({
        input: makeInput(input.prompt),
        sessionId: input.sessionId,
        source: DispatchSource.SCHEDULER,
      });
      return result.status === SessionRunDispatchStatus.QUEUED
        ? { queued: true }
        : { runId: result.runId };
    },
    isSessionActive: (sessionId) => activeRuns.has(sessionId),
    stopSession: () => true,
  });

  const createScheduler = () => {
    const scheduler = new SessionSlotScheduler(
      database.dispatchQueue,
      database.sessions,
      database.taskSessions,
      database.appSettings,
      database.boardTasks,
      broker,
      sessionOps,
      boardTasks,
      (error) => {
        backgroundErrors.push(error);
      },
    );
    activeScheduler = scheduler;
    boardTasks.setTaskSlotStateObserver((taskId, options) => {
      scheduler.syncTaskSlot(taskId, options);
    });
    return scheduler;
  };

  const scheduler = createScheduler();

  const createSession = (title: string, lastSeq = 0) =>
    database.sessions.create({
      approvalPolicy: null,
      createdAt: Date.now(),
      id: randomUUID(),
      lastSeq,
      modelId: "gpt-test",
      providerId: "openai",
      thinkingLevel: ThinkingLevel.MEDIUM,
      title,
      workspaceId,
    });

  const createTaskWithSessions = async (title: string, sessionTitles: readonly string[]) => {
    const task = await boardTasks.createTask({
      objective: `Objective for ${title}`,
      primaryWorkspaceId: workspaceId,
      title,
    });
    const sessions = [];
    for (const sessionTitle of sessionTitles) {
      const session = createSession(sessionTitle);
      await boardTasks.attachSession({ sessionId: session.id, taskId: task.id });
      sessions.push(session);
    }
    return { sessions, task };
  };

  const finishRun = async (
    targetScheduler: SessionSlotScheduler,
    sessionId: string,
    outcome: "completed" | "failed" | "aborted",
  ) => {
    const active = activeRuns.get(sessionId);
    assert.ok(active, `expected active run on session ${sessionId}`);
    const type =
      outcome === "completed"
        ? HarnessEventType.RUN_COMPLETED
        : outcome === "failed"
          ? HarnessEventType.RUN_FAILED
          : HarnessEventType.RUN_ABORTED;
    const event: HarnessEvent = {
      data: outcome === "completed" ? {} : { code: "ERR", message: "boom" },
      id: randomUUID(),
      runId: active.runId,
      seq: 1,
      sessionId,
      timestamp: Date.now(),
      type,
    };
    targetScheduler.recordRunTerminalEvent(event);
    await boardTasks.handleEvent(event);
    activeRuns.delete(sessionId);
    targetScheduler.onSessionRunFinished(sessionId, active.runId);
  };

  const completeTask = async (taskId: string) => {
    await boardTasks.update(taskId, { status: BoardTaskStatus.COMPLETED });
  };

  const cleanup = async () => {
    scheduler.close();
    interactions.close();
    broker.clear();
    database.close();
    await rm(tempDir, { force: true, recursive: true });
  };

  return {
    activeRuns,
    backgroundErrors,
    boardTasks,
    broker,
    cleanup,
    completeTask,
    createScheduler,
    createSession,
    createTaskWithSessions,
    database,
    failNextStartRun: (error: Error) => {
      nextStartRunError = error;
    },
    finishRun,
    followUps,
    interactions,
    scheduler,
    startedRuns,
    steers,
    tempDir,
    workspaceId,
  };
}

test("limits concurrency by Task and launches all runnable sessions of a Task in parallel when its turn arrives", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1", "T1-S2"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1", "T2-S2"]);
    const [t1s1, t1s2] = t1.sessions;
    const [t2s1, t2s2] = t2.sessions;
    assert.ok(t1s1 && t1s2 && t2s1 && t2s2);

    // Task 1 拿 1 个槽位后，旗下的 T1-S1 和 T1-S2 一起并行启动
    const r1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1-s1 run"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const r2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1-s2 run"),
      sessionId: t1s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(r1.status, SessionRunDispatchStatus.STARTED);
    assert.equal(r2.status, SessionRunDispatchStatus.STARTED);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskSessionCount, 2);

    // Task 2 的两个 Session 均入队等待 Task 1 释放槽位（同时验证附件 data 完整保留与发车后剥离）
    const attachment = {
      data: Buffer.from("hello-attachment").toString("base64"),
      mimeType: "text/plain",
      name: "note.txt",
      size: 16,
    };
    const q1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2-s1 run", [attachment]),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const q2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2-s2 run"),
      sessionId: t2s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(q1.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(q2.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(h.scheduler.getSlotSnapshot().queuedTaskCount, 1);

    // T1-S1 结束但 T1-S2 仍在跑 -> Task 1 继续持有槽位，Task 2 不启动
    await h.finishRun(h.scheduler, t1s1.id, "completed");
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);
    assert.ok(!h.activeRuns.has(t2s1.id));
    assert.ok(!h.activeRuns.has(t2s2.id));

    // T1-S2 也结束 -> Task 1 进入待验收（confirmation），尚未标记完成，继续占据槽位！
    await h.finishRun(h.scheduler, t1s2.id, "completed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t1.task.id)?.status, BoardTaskStatus.CONFIRMATION);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);
    assert.ok(!h.activeRuns.has(t2s1.id));
    assert.ok(!h.activeRuns.has(t2s2.id));

    // 用户确认完成 Task 1 -> 释放槽位，Task 2 拿槽并一次性并行拉起 T2-S1 与 T2-S2
    await h.completeTask(t1.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), false);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.ok(h.activeRuns.has(t2s1.id));
    assert.ok(h.activeRuns.has(t2s2.id));

    const t2s1Run = h.startedRuns.find((run) => run.sessionId === t2s1.id);
    assert.equal(t2s1Run?.input.attachments[0]?.data, attachment.data);
    const dispatchedRow = h.database.dispatchQueue.find(q1.queueItem.id);
    assert.equal(dispatchedRow?.status, DispatchQueueStatus.DISPATCHED);
    assert.ok(!dispatchedRow.payloadJson.includes(attachment.data));

    // 动态调大 maxConcurrentTasks 立即拉起等待中的 Task 3
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const [t3s1] = t3.sessions;
    assert.ok(t3s1);
    const q3 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t3-s1 run"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(q3.status, SessionRunDispatchStatus.QUEUED);
    h.database.appSettings.setTaskCenterMaxConcurrentTasks(2, Date.now());
    h.scheduler.onSettingsChanged();
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), true);
    assert.ok(h.activeRuns.has(t3s1.id));
  } finally {
    await h.cleanup();
  }
});

test("standalone unlinked sessions and idle task-session direct chats run immediately without consuming Task slots", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1"]);
    const standalone = h.createSession("Standalone Chat");
    const [t1s1] = t1.sessions;
    const [t2s1] = t2.sessions;
    assert.ok(t1s1 && t2s1);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);

    // 独立会话在 Task 满额时仍立即执行、不占槽位、不入队、不建 Task
    const standaloneRes = await h.scheduler.enqueueOrDeliver({
      input: makeInput("hello standalone"),
      sessionId: standalone.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(standaloneRes.status, SessionRunDispatchStatus.STARTED);
    assert.equal(h.scheduler.isDirectRunSession(standalone.id), true);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);
    assert.equal(h.database.dispatchQueue.list({ sessionId: standalone.id }).length, 0);

    // 调度派发拒绝未关联 Task 的独立会话
    const unlinked = h.createSession("Unlinked");
    await assert.rejects(
      () =>
        h.scheduler.enqueueOrDeliver({
          input: makeInput("scheduler dispatch"),
          sessionId: unlinked.id,
          source: DispatchSource.SCHEDULER,
        }),
      (error: unknown) =>
        error instanceof DispatchQueueServiceError &&
        error.code === TaskCenterErrorCode.TASK_INVALID,
    );

    // 已关联 Task 2 的空闲无排队会话，用户在 /$chatId 直接发消息也立即执行、不占 Task 槽位
    const directTaskChat = await h.scheduler.enqueueOrDeliver({
      input: makeInput("manual chat in task 2"),
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(directTaskChat.status, SessionRunDispatchStatus.STARTED);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.isDirectRunSession(t2s1.id), true);
    assert.deepEqual(
      new Set(h.scheduler.getSlotSnapshot().directRunningSessionIds),
      new Set([standalone.id, t2s1.id]),
    );
  } finally {
    await h.cleanup();
  }
});

test("deep chat on a queued task session lets user choose append vs send_now, keeping queued items until user run finishes", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1", "T2-S2"]);
    const [t1s1] = t1.sessions;
    const [t2s1, t2s2] = t2.sessions;
    assert.ok(t1s1 && t2s1 && t2s2);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1 busy"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M1 queued"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const k1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("K1 sibling queued"),
      sessionId: t2s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(m1.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(k1.status, SessionRunDispatchStatus.QUEUED);

    // 1. 用户选「跟在后面 (append)」：追加到队尾
    const m2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M2 appended"),
      queueAction: DispatchQueueSubmitAction.APPEND,
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(m2.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m2.queueItem.position, 1);
    assert.ok(!h.activeRuns.has(t2s1.id));

    // 2. 用户选「直接发送 (send_now)」：立即执行用户消息、不占 Task 槽位，原队列 M1/M2 保留等待
    const userDirect = await h.scheduler.enqueueOrDeliver({
      input: makeInput("User direct message"),
      queueAction: DispatchQueueSubmitAction.SEND_NOW,
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(userDirect.status, SessionRunDispatchStatus.STARTED);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "User direct message");
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.listQueue({ sessionId: t2s1.id }).items.length, 2);

    // 3. 用户直聊期间 Task 1 完成并被用户确认完成释放槽位 -> Task 2 拿到槽位，同 Task 空闲的 T2-S2 立即并行启动；
    //    而被用户占用的 T2-S1 必须等用户本轮结束后才执行 M1！
    await h.finishRun(h.scheduler, t1s1.id, "completed");
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);
    await h.completeTask(t1.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.ok(h.activeRuns.has(t2s2.id));
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "User direct message");
    assert.equal(
      h.database.dispatchQueue.find(m1.queueItem.id)?.status,
      DispatchQueueStatus.QUEUED,
    );

    // 4. 用户直聊本轮 completed -> 因 Task 2 已持槽，自动顺延启动原队列队首 M1
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    await delay(10);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "M1 queued");
    assert.equal(h.scheduler.isDirectRunSession(t2s1.id), false);

    // 5. 若用户直接发送的 Run 发生在 Task 尚未持槽时：completed 原队列继续 queued 等待；failed 暂停原队列，且因从未持槽而不反向抢占槽位
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const [t3s1] = t3.sessions;
    assert.ok(t3s1);
    const t3m1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("T3 M1"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(t3m1.status, SessionRunDispatchStatus.QUEUED);
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("T3 user direct ok"),
      queueAction: DispatchQueueSubmitAction.SEND_NOW,
      sessionId: t3s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    await h.finishRun(h.scheduler, t3s1.id, "completed");
    await delay(10);
    assert.ok(!h.activeRuns.has(t3s1.id));
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), false);
    assert.equal(
      h.database.dispatchQueue.find(t3m1.queueItem.id)?.status,
      DispatchQueueStatus.QUEUED,
    );

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("T3 user direct fail"),
      queueAction: DispatchQueueSubmitAction.SEND_NOW,
      sessionId: t3s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    await h.finishRun(h.scheduler, t3s1.id, "failed");
    await delay(10);
    const t3m1After = h.database.dispatchQueue.find(t3m1.queueItem.id);
    assert.equal(t3m1After?.status, DispatchQueueStatus.PAUSED);
    assert.equal(t3m1After?.pauseReason, DispatchPauseReason.PRIOR_RUN_FAILED);
    assert.equal(h.database.boardTasks.find(t3.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), false);
  } finally {
    await h.cleanup();
  }
});

test("does not waste a Task slot when a Task's only queued session is busy with user direct chat", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1"]);
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const [t1s1] = t1.sessions;
    const [t2s1] = t2.sessions;
    const [t3s1] = t3.sessions;
    assert.ok(t1s1 && t2s1 && t3s1);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2 queued"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t3 queued"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });

    // 用户在 T2-S1 点「直接发送」，占用 T2 唯一的待执行会话
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2 direct"),
      queueAction: DispatchQueueSubmitAction.SEND_NOW,
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });

    // Task 1 确认完成释放槽位：Task 2 无空闲待执行会话，槽位分配给 Task 3 不空占
    await h.finishRun(h.scheduler, t1s1.id, "completed");
    await h.completeTask(t1.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), true);
    assert.ok(h.activeRuns.has(t3s1.id));

    // 用户结束 T2 直聊后（因仍有 t2 queued 保持 queued 不抢槽），等 T3 确认完成即立刻轮到 T2
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    await h.finishRun(h.scheduler, t3s1.id, "completed");
    await h.completeTask(t3.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "t2 queued");
  } finally {
    await h.cleanup();
  }
});

test("consumes same-session items sequentially, pauses only the failed/aborted session without disrupting sibling sessions of the same Task", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1", "T2-S2"]);
    const [t1s1] = t1.sessions;
    const [t2s1, t2s2] = t2.sessions;
    assert.ok(t1s1 && t2s1 && t2s2);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M1"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M2"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m3 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M3"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("Sibling K1"),
      sessionId: t2s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(m1.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m2.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m3.status, SessionRunDispatchStatus.QUEUED);

    await h.finishRun(h.scheduler, t1s1.id, "completed");
    await h.completeTask(t1.task.id);
    await delay(10);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "M1");
    assert.equal(h.activeRuns.get(t2s2.id)?.input.prompt, "Sibling K1");

    // 运行 M1 期间编辑 M2，M1 完成后顺延 M2
    h.scheduler.updateItem(m2.queueItem.id, "M2 edited");
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    await delay(10);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "M2 edited");

    // M2 失败 -> 仅暂停 T2-S1 的 M3，Task 归约为 waiting/failed（不被 paused 掩盖），同 Task 的 T2-S2 继续并行执行
    await h.finishRun(h.scheduler, t2s1.id, "failed");
    await delay(10);
    assert.equal(
      h.database.dispatchQueue.find(m3.queueItem.id)?.status,
      DispatchQueueStatus.PAUSED,
    );
    assert.equal(
      h.database.dispatchQueue.find(m3.queueItem.id)?.pauseReason,
      DispatchPauseReason.PRIOR_RUN_FAILED,
    );
    assert.equal(h.database.boardTasks.find(t2.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.ok(h.activeRuns.has(t2s2.id));

    // 新追加 M4 不会跳过 paused 队首 M3；T2-S2 跑完后因 Task 2 仍处于 waiting/failed 待人处理，继续占槽
    const m4 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M4 after paused"),
      queueAction: DispatchQueueSubmitAction.APPEND,
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(m4.status, SessionRunDispatchStatus.QUEUED);
    await h.finishRun(h.scheduler, t2s2.id, "completed");
    await delay(10);
    assert.ok(!h.activeRuns.has(t2s1.id));
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);

    // 正常调度队列中的 aborted 同样暂停后续排队项并继续占槽（取消阻塞队首 M3 后 M4 自动在原槽位启动，再追加 M5）
    const m5 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M5 after M4"),
      queueAction: DispatchQueueSubmitAction.APPEND,
      sessionId: t2s1.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(m5.status, SessionRunDispatchStatus.QUEUED);
    h.scheduler.cancelItem(m3.queueItem.id);
    await delay(10);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "M4 after paused");
    await h.finishRun(h.scheduler, t2s1.id, "aborted");
    await delay(10);
    assert.equal(
      h.database.dispatchQueue.find(m5.queueItem.id)?.status,
      DispatchQueueStatus.PAUSED,
    );
    assert.equal(
      h.database.dispatchQueue.find(m5.queueItem.id)?.pauseReason,
      DispatchPauseReason.PRIOR_RUN_FAILED,
    );
    assert.equal(h.database.boardTasks.find(t2.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
  } finally {
    await h.cleanup();
  }
});

test("single-item runNow runs completely detached from queue ordering and Task slots, and rejects running session with 409", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1", "T2-S2"]);
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const [t1s1] = t1.sessions;
    const [t2s1, t2s2] = t2.sessions;
    const [t3s1] = t3.sessions;
    assert.ok(t1s1 && t2s1 && t2s2 && t3s1);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1 running"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M1"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const attachment = {
      data: Buffer.from("run-now-payload").toString("base64"),
      mimeType: "text/plain",
      name: "urgent.txt",
      size: 15,
    };
    const m2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M2", [attachment]),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m3 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M3"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const m4 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("M4"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("Other session K1"),
      sessionId: t2s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(m1.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m2.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m3.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(m4.status, SessionRunDispatchStatus.QUEUED);

    h.database.dispatchQueue.update(m1.queueItem.id, {
      pauseReason: DispatchPauseReason.PRIOR_RUN_FAILED,
      status: DispatchQueueStatus.PAUSED,
      updatedAt: Date.now(),
    });

    // 1. 对 M2 点「立即执行」：直接独立启动，不重排队列、不改 priority、不占 Task 槽位、不拉起 T2-S2
    const result = await h.scheduler.runNow(m2.queueItem.id);
    assert.equal(result.started, true);
    assert.ok(result.runId);
    assert.equal(h.activeRuns.get(t2s1.id)?.input.prompt, "M2");
    assert.equal(h.activeRuns.get(t2s1.id)?.input.attachments[0]?.data, attachment.data);
    assert.ok(!h.activeRuns.has(t2s2.id));
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.isDirectRunSession(t2s1.id), true);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);

    const dispatchedM2 = h.database.dispatchQueue.find(m2.queueItem.id);
    assert.equal(dispatchedM2?.status, DispatchQueueStatus.DISPATCHED);
    assert.equal(dispatchedM2?.position, 1);
    assert.equal(dispatchedM2?.priority, m2.queueItem.priority);
    assert.ok(!dispatchedM2?.payloadJson.includes(attachment.data));

    const remaining = h.scheduler.listQueue({ sessionId: t2s1.id }).items;
    assert.deepEqual(
      remaining.map((item) => ({
        id: item.id,
        pauseReason: item.pauseReason,
        position: item.position,
        status: item.status,
      })),
      [
        {
          id: m1.queueItem.id,
          pauseReason: DispatchPauseReason.PRIOR_RUN_FAILED,
          position: 0,
          status: DispatchQueueStatus.PAUSED,
        },
        {
          id: m3.queueItem.id,
          pauseReason: null,
          position: 2,
          status: DispatchQueueStatus.QUEUED,
        },
        {
          id: m4.queueItem.id,
          pauseReason: null,
          position: 3,
          status: DispatchQueueStatus.QUEUED,
        },
      ],
    );

    // 2. 运行中触发审批等待事件，也绝不把 Task 2 纳入槽位
    await h.boardTasks.handleEvent({
      data: {
        approvalId: randomUUID(),
        risk: "test",
        summary: "cmd",
        target: "cmd",
        toolCallId: "tc-run-now",
        toolName: "run_command",
      },
      id: randomUUID(),
      runId: result.runId,
      seq: 1,
      sessionId: t2s1.id,
      timestamp: Date.now(),
      type: HarnessEventType.APPROVAL_REQUESTED,
    });
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);

    // 运行中调用 runNow 返回 409 DISPATCH_QUEUE_SESSION_RUNNING
    await assert.rejects(
      () => h.scheduler.runNow(m3.queueItem.id),
      (error: unknown) =>
        error instanceof DispatchQueueServiceError &&
        error.code === TaskCenterErrorCode.QUEUE_ITEM_SESSION_RUNNING,
    );

    // 3. M2 完成后不占槽、不顺延其余排队项
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.isDirectRunSession(t2s1.id), false);
    assert.ok(!h.activeRuns.has(t2s1.id));

    // 4. 对 M3 点「立即执行」并 failed：不暂停同会话的 M4，且即使 Task 2 进入 waiting 也不占槽
    const m3Result = await h.scheduler.runNow(m3.queueItem.id);
    assert.equal(m3Result.started, true);
    await h.finishRun(h.scheduler, t2s1.id, "failed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t2.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(
      h.database.dispatchQueue.find(m4.queueItem.id)?.status,
      DispatchQueueStatus.QUEUED,
    );
    assert.equal(h.database.dispatchQueue.find(m4.queueItem.id)?.position, 3);

    // 5. 仅含单条排队项的 Task 3：runNow 跑完进入 confirmation 同样不占槽
    const t3m1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("T3 only item"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(t3m1.status, SessionRunDispatchStatus.QUEUED);
    const t3Run = await h.scheduler.runNow(t3m1.queueItem.id);
    assert.equal(t3Run.started, true);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), false);
    await h.finishRun(h.scheduler, t3s1.id, "completed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t3.task.id)?.status, BoardTaskStatus.CONFIRMATION);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), false);

    // 6. startRun 启动前抛错：仅恢复目标项原始 status / pauseReason 与附件 data，不暂停其余排队项也不占槽
    const rollbackItem = h.database.dispatchQueue.enqueue({
      createdAt: Date.now(),
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      pauseReason: DispatchPauseReason.PRIOR_RUN_FAILED,
      payloadJson: JSON.stringify(makeInput("M5 start error", [attachment])),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
      status: DispatchQueueStatus.PAUSED,
      taskId: t2.task.id,
    });
    h.failNextStartRun(new Error("provider unavailable"));
    await assert.rejects(() => h.scheduler.runNow(rollbackItem.id), /provider unavailable/);
    const restoredItem = h.database.dispatchQueue.find(rollbackItem.id);
    assert.equal(restoredItem?.status, DispatchQueueStatus.PAUSED);
    assert.equal(restoredItem?.pauseReason, DispatchPauseReason.PRIOR_RUN_FAILED);
    assert.equal(restoredItem?.dispatchedRunId, null);
    assert.ok(restoredItem?.payloadJson.includes(attachment.data));
    assert.equal(
      h.database.dispatchQueue.find(m4.queueItem.id)?.status,
      DispatchQueueStatus.QUEUED,
    );
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.isDirectRunSession(t2s1.id), false);
  } finally {
    await h.cleanup();
  }
});

test("keeps Task slot occupied while awaiting approval, input, confirmation, blocked report, or failure, and releases only on complete, archive, or delete", async () => {
  const h = await createSchedulerHarness({
    approvalTimeoutMs: 40,
    maxConcurrentTasks: 1,
  });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1", "T1-S2"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1"]);
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const t4 = await h.createTaskWithSessions("Task 4", ["T4-S1"]);
    const [t1s1, t1s2] = t1.sessions;
    const [t2s1] = t2.sessions;
    const [t3s1] = t3.sessions;
    const [t4s1] = t4.sessions;
    assert.ok(t1s1 && t1s2 && t2s1 && t3s1 && t4s1);

    const r1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1-s1"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const r2 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1-s2"),
      sessionId: t1s2.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(r1.status, SessionRunDispatchStatus.STARTED);
    assert.equal(r2.status, SessionRunDispatchStatus.STARTED);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t3"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });
    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t4"),
      sessionId: t4s1.id,
      source: DispatchSource.SCHEDULER,
    });

    // 1. Task 1 全部 Session 分别阻塞在审批与提问上 -> 视为运行过程，继续占槽，绝不提前拉起 Task 2
    const approval1Id = randomUUID();
    const approval1 = h.interactions.requestApproval({
      approvalId: approval1Id,
      risk: "test",
      runId: r1.runId,
      sessionId: t1s1.id,
      summary: "cmd 1",
      target: "cmd 1",
      toolCallId: "tc-1",
      toolName: "run_command",
    });
    const input2Id = randomUUID();
    const input2 = h.interactions.requestInput({
      inputId: input2Id,
      questions: [
        {
          allowCustomInput: true,
          header: "Q",
          id: "q1",
          multiSelect: false,
          options: [{ description: "a", label: "A" }],
          question: "Pick?",
        },
      ],
      runId: r2.runId,
      sessionId: t1s2.id,
    });
    await delay(5);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);
    assert.ok(!h.activeRuns.has(t2s1.id));

    // 批准/回答立即停表并原地继续，重复审批返回 409 CONFLICT
    h.interactions.resolveApproval(t1s1.id, r1.runId, approval1Id, ApprovalDecision.APPROVED);
    assert.throws(
      () =>
        h.interactions.resolveApproval(t1s1.id, r1.runId, approval1Id, ApprovalDecision.APPROVED),
      (error: unknown) =>
        error instanceof HumanInteractionServiceError &&
        error.code === HumanInteractionErrorCode.CONFLICT,
    );
    assert.equal(await approval1.result, ApprovalDecision.APPROVED);
    h.interactions.resolveInput(t1s2.id, r2.runId, input2Id, {
      action: UserInputResponseAction.SUBMIT,
      answers: [{ questionId: "q1", selectedOption: "A", value: "A" }],
    });
    assert.equal((await input2.result).status, "submitted");
    await delay(60);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);

    // 2. Task 1 全部 Run 完成进入 confirmation（待验收）-> 仍占槽；打回修改 reopen 直接复用原槽位
    await h.finishRun(h.scheduler, t1s1.id, "completed");
    await h.finishRun(h.scheduler, t1s2.id, "completed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t1.task.id)?.status, BoardTaskStatus.CONFIRMATION);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);
    assert.ok(!h.activeRuns.has(t2s1.id));

    await h.boardTasks.reopen(t1.task.id, { prompt: "请补一下测试", sessionId: t1s1.id });
    assert.equal(h.activeRuns.get(t1s1.id)?.input.prompt, "请补一下测试");
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 1);
    await h.finishRun(h.scheduler, t1s1.id, "completed");
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), true);

    // 确认完成 Task 1 -> 释放槽位，拉起 Task 2
    await h.completeTask(t1.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t1.task.id), false);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.ok(h.activeRuns.has(t2s1.id));

    // 3. Task 2 上报 blocked 结束 -> 仍占槽；归档 Task 2 释放槽位并拉起 Task 3；恢复归档重新占槽
    await h.boardTasks.recordSessionReport({
      outcome: TaskReportOutcome.BLOCKED,
      sessionId: t2s1.id,
      summary: "缺少外部接口文档",
    });
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t2.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.ok(!h.activeRuns.has(t3s1.id));

    await h.boardTasks.update(t2.task.id, { archived: true });
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), false);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), true);
    assert.ok(h.activeRuns.has(t3s1.id));

    // 4. Task 3 失败 -> 仍占槽；删除 Task 3 释放槽位并拉起 Task 4
    await h.finishRun(h.scheduler, t3s1.id, "failed");
    await delay(10);
    assert.equal(h.database.boardTasks.find(t3.task.id)?.status, BoardTaskStatus.WAITING);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), true);
    assert.ok(!h.activeRuns.has(t4s1.id));

    h.boardTasks.delete(t3.task.id);
    await delay(10);
    assert.equal(h.scheduler.holdsTaskSlot(t3.task.id), false);
    assert.equal(h.scheduler.holdsTaskSlot(t4.task.id), true);
    assert.ok(h.activeRuns.has(t4s1.id));

    // 恢复已归档且仍处于 waiting 的 Task 2 -> 重新计入占槽
    await h.boardTasks.update(t2.task.id, { archived: false });
    assert.equal(h.scheduler.holdsTaskSlot(t2.task.id), true);
    assert.equal(h.scheduler.getSlotSnapshot().activeTaskUsed, 2);
  } finally {
    await h.cleanup();
  }
});

test("pauses persisted queued items on daemon restart recovery, allows direct user chat and single runNow, and resumes on resumeAllPaused", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 2 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1"]);
    const t3 = await h.createTaskWithSessions("Task 3", ["T3-S1"]);
    const standalone = h.createSession("Standalone");
    const [t1s1] = t1.sessions;
    const [t2s1] = t2.sessions;
    const [t3s1] = t3.sessions;
    assert.ok(t1s1 && t2s1 && t3s1);

    const now = Date.now();
    const q1 = h.database.dispatchQueue.enqueue({
      createdAt: now,
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      payloadJson: JSON.stringify(makeInput("before restart 1")),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
      status: DispatchQueueStatus.QUEUED,
      taskId: t1.task.id,
    });
    const q2 = h.database.dispatchQueue.enqueue({
      createdAt: now + 1,
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      payloadJson: JSON.stringify(makeInput("before restart 2")),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
      status: DispatchQueueStatus.QUEUED,
      taskId: t2.task.id,
    });

    const restarted = h.createScheduler();
    const recovery1 = restarted.recoverOnStartup();
    assert.equal(recovery1.newlyPausedCount, 2);
    assert.equal(recovery1.pausedCount, 2);
    assert.equal(recovery1.queuePaused, true);
    assert.equal(h.database.dispatchQueue.find(q1.id)?.status, DispatchQueueStatus.PAUSED);
    assert.equal(h.database.dispatchQueue.find(q2.id)?.status, DispatchQueueStatus.PAUSED);

    // 暂停期间新调度派发只入队不自动发车；但用户独立直聊仍不受阻塞
    const newMsg = await restarted.enqueueOrDeliver({
      input: makeInput("scheduled while paused"),
      sessionId: t3s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(newMsg.status, SessionRunDispatchStatus.QUEUED);
    const directRes = await restarted.enqueueOrDeliver({
      input: makeInput("standalone while paused"),
      sessionId: standalone.id,
      source: DispatchSource.USER_DIRECT,
    });
    assert.equal(directRes.status, SessionRunDispatchStatus.STARTED);
    assert.equal(restarted.getSlotSnapshot().activeTaskUsed, 0);

    // 二次重启仍保持暂停
    restarted.close();
    const restartedTwice = h.createScheduler();
    const recovery2 = restartedTwice.recoverOnStartup();
    assert.equal(recovery2.pausedCount, 3);
    assert.equal(recovery2.queuePaused, true);

    // 允许单条立即执行：脱离队列独立运行，不占 Task 槽位，且 queuePaused 保持 true
    const single = await restartedTwice.runNow(q1.id);
    assert.equal(single.started, true);
    assert.equal(restartedTwice.isQueuePaused(), true);
    assert.equal(restartedTwice.getPausedRestartCount(), 2);
    assert.equal(restartedTwice.holdsTaskSlot(t1.task.id), false);
    assert.equal(restartedTwice.isDirectRunSession(t1s1.id), true);
    assert.equal(restartedTwice.getSlotSnapshot().activeTaskUsed, 0);
    assert.ok(!h.activeRuns.has(t2s1.id));

    // 全部恢复：因 T1 为 runNow 不占槽，maxConcurrentTasks = 2 时 T2 与 T3 同时拿槽启动
    const resumed = restartedTwice.resumeAllPaused();
    await delay(10);
    assert.equal(resumed.queuePaused, false);
    assert.equal(resumed.resumedCount, 2);
    assert.ok(h.activeRuns.has(t2s1.id));
    assert.ok(h.activeRuns.has(t3s1.id));
    assert.equal(restartedTwice.getSlotSnapshot().activeTaskUsed, 2);

    // T1 跑完进入 confirmation 仍不占槽；将其标记完成后，再追加排队的 T4 验证重启槽位恢复
    await h.finishRun(restartedTwice, t1s1.id, "completed");
    assert.equal(restartedTwice.holdsTaskSlot(t1.task.id), false);
    await h.completeTask(t1.task.id);

    const t4 = await h.createTaskWithSessions("Task 4", ["T4-S1"]);
    const [t4s1] = t4.sessions;
    assert.ok(t4s1);
    const q4 = await restartedTwice.enqueueOrDeliver({
      input: makeInput("queued task 4"),
      sessionId: t4s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(q4.status, SessionRunDispatchStatus.QUEUED);

    // 重启前已处于 confirmation / waiting 的未完成 Task（T2 / T3），在 recoverOnStartup 后仍恢复计入占槽
    await h.finishRun(restartedTwice, t2s1.id, "completed");
    await h.finishRun(restartedTwice, t3s1.id, "aborted");
    restartedTwice.close();
    const restartedThird = h.createScheduler();
    restartedThird.recoverOnStartup();
    assert.equal(restartedThird.holdsTaskSlot(t2.task.id), true);
    assert.equal(restartedThird.holdsTaskSlot(t3.task.id), true);
    assert.equal(restartedThird.getSlotSnapshot().activeTaskUsed, 2);
    restartedThird.resumeAllPaused();
    await delay(10);
    assert.ok(!h.activeRuns.has(t4s1.id));

    // 确认完成 T2 后释放 1 个槽位，T4 立即启动
    await h.completeTask(t2.task.id);
    await delay(10);
    assert.equal(restartedThird.holdsTaskSlot(t2.task.id), false);
    assert.ok(h.activeRuns.has(t4s1.id));
    restartedThird.close();
  } finally {
    await h.cleanup();
  }
});

test("delivers followUp/steer directly when running with empty queue, and appends for FIFO when cross-run queue is non-empty", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const [t1s1] = t1.sessions;
    assert.ok(t1s1);

    const r1 = await h.scheduler.enqueueOrDeliver({
      input: makeInput("initial"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(r1.status, SessionRunDispatchStatus.STARTED);

    const followUp = await h.scheduler.enqueueOrDeliver({
      deliveryMode: DispatchDeliveryMode.FOLLOW_UP,
      input: makeInput("inline follow up"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(followUp.status, SessionRunDispatchStatus.DELIVERED);
    assert.equal(followUp.deliveryMode, DispatchDeliveryMode.FOLLOW_UP);
    assert.equal(h.followUps.length, 1);

    h.database.dispatchQueue.enqueue({
      createdAt: Date.now(),
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      payloadJson: JSON.stringify(makeInput("M2 pending")),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
      status: DispatchQueueStatus.QUEUED,
      taskId: t1.task.id,
    });
    const m3 = await h.scheduler.enqueueOrDeliver({
      deliveryMode: DispatchDeliveryMode.FOLLOW_UP,
      input: makeInput("M3 after M2"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(m3.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(h.followUps.length, 1);

    const steer = await h.scheduler.enqueueOrDeliver({
      deliveryMode: DispatchDeliveryMode.STEER,
      input: makeInput("urgent steer"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(steer.status, SessionRunDispatchStatus.DELIVERED);
    assert.equal(steer.deliveryMode, DispatchDeliveryMode.STEER);
    assert.equal(h.steers.length, 1);
  } finally {
    await h.cleanup();
  }
});

test("HTTP routes support queueAction append vs send_now, sanitized queued payloads, Task slot snapshot, run-now, cancel, resume-all, and mutation guard", async () => {
  const h = await createSchedulerHarness({ maxConcurrentTasks: 1 });
  const config = loadHarnessConfig({
    PI_HARNESS_DATA_PATH: join(h.tempDir, "cfg-data"),
    PI_HARNESS_WORKTREES_PATH: join(h.tempDir, "cfg-wt"),
  });
  const server = Fastify({ logger: false });
  const fakeSessions = {} as unknown as SessionService;
  await registerDispatchQueueRoutes(server, config, h.scheduler);
  await registerSessionRoutes(server, config, fakeSessions, new SessionEventBroker(), h.scheduler);

  const originHeaders = {
    origin: config.webUrl,
    "x-pi-harness-request": "1",
  };

  try {
    const t1 = await h.createTaskWithSessions("Task 1", ["T1-S1"]);
    const t2 = await h.createTaskWithSessions("Task 2", ["T2-S1"]);
    const [t1s1] = t1.sessions;
    const [t2s1] = t2.sessions;
    assert.ok(t1s1 && t2s1);

    await h.scheduler.enqueueOrDeliver({
      input: makeInput("t1 running"),
      sessionId: t1s1.id,
      source: DispatchSource.SCHEDULER,
    });
    const seeded = await h.scheduler.enqueueOrDeliver({
      input: makeInput("t2 queued by scheduler"),
      sessionId: t2s1.id,
      source: DispatchSource.SCHEDULER,
    });
    assert.equal(seeded.status, SessionRunDispatchStatus.QUEUED);

    // 用户选择「跟在后面 (append)」且携带附件：不透出 base64 data
    const secretBase64 = Buffer.from("super-large-attachment").toString("base64");
    const appendRes = await server.inject({
      headers: originHeaders,
      method: "POST",
      payload: {
        attachments: [{ data: secretBase64, mimeType: "text/plain", name: "a.txt", size: 22 }],
        prompt: "user appended",
        queueAction: DispatchQueueSubmitAction.APPEND,
      },
      url: `/api/sessions/${t2s1.id}/runs`,
    });
    assert.equal(appendRes.statusCode, 202);
    const appendBody = appendRes.json();
    assert.equal(appendBody.status, SessionRunDispatchStatus.QUEUED);
    assert.equal(appendBody.queueItem.taskId, t2.task.id);
    assert.equal(appendBody.queueItem.attachmentCount, 1);
    assert.ok(!appendBody.queueItem.payloadJson.includes(secretBase64));

    // 缺少自定义头拒绝写操作
    const unauthPatch = await server.inject({
      method: "PATCH",
      payload: { prompt: "hijack" },
      url: `/api/dispatch-queue/${appendBody.queueItem.id}`,
    });
    assert.equal(unauthPatch.statusCode, 403);

    // GET 列表返回按 Task 统计的 slots
    const listRes = await server.inject({
      method: "GET",
      url: `/api/dispatch-queue?sessionId=${t2s1.id}`,
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().items.length, 2);
    assert.equal(listRes.json().slots.activeTaskUsed, 1);
    assert.equal(listRes.json().slots.queuedTaskCount, 1);

    // PATCH 编辑
    const patchRes = await server.inject({
      headers: originHeaders,
      method: "PATCH",
      payload: { prompt: "edited appended" },
      url: `/api/dispatch-queue/${appendBody.queueItem.id}`,
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().prompt, "edited appended");

    // 用户选择「直接发送 (send_now)」：立即启动且保留原 2 条队列
    const sendNowRes = await server.inject({
      headers: originHeaders,
      method: "POST",
      payload: {
        prompt: "user direct send_now",
        queueAction: DispatchQueueSubmitAction.SEND_NOW,
      },
      url: `/api/sessions/${t2s1.id}/runs`,
    });
    assert.equal(sendNowRes.statusCode, 202);
    assert.equal(sendNowRes.json().status, SessionRunDispatchStatus.STARTED);

    // 运行中对队列项调用 run-now 返回 409
    const conflictRunNow = await server.inject({
      headers: originHeaders,
      method: "POST",
      url: `/api/dispatch-queue/${seeded.queueItem.id}/run-now`,
    });
    assert.equal(conflictRunNow.statusCode, 409);
    assert.equal(conflictRunNow.json().code, TaskCenterErrorCode.QUEUE_ITEM_SESSION_RUNNING);

    // 结束用户直聊后，调用 run-now 立即独立启动第一条（不占槽），DELETE 取消第二条
    await h.finishRun(h.scheduler, t2s1.id, "completed");
    const runNowRes = await server.inject({
      headers: originHeaders,
      method: "POST",
      url: `/api/dispatch-queue/${seeded.queueItem.id}/run-now`,
    });
    assert.equal(runNowRes.statusCode, 200);
    assert.equal(runNowRes.json().started, true);
    assert.equal(runNowRes.json().slots.activeTaskUsed, 1);
    assert.deepEqual(runNowRes.json().slots.directRunningSessionIds, [t2s1.id]);

    const delRes = await server.inject({
      headers: originHeaders,
      method: "DELETE",
      url: `/api/dispatch-queue/${appendBody.queueItem.id}`,
    });
    assert.equal(delRes.statusCode, 204);

    const resumeRes = await server.inject({
      headers: originHeaders,
      method: "POST",
      url: "/api/dispatch-queue/resume-all",
    });
    assert.equal(resumeRes.statusCode, 200);
    assert.equal(resumeRes.json().queuePaused, false);
  } finally {
    await server.close();
    await h.cleanup();
  }
});
