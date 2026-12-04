import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ThinkingLevel } from "@pi-harness/agent-runtime/thinking-level";
import { ApprovalPolicy } from "@pi-harness/policy";
import {
  BoardTaskStatus,
  DispatchDeliveryMode,
  DispatchPriority,
  DispatchQueueStatus,
  DispatchSource,
  WorktreeState,
} from "../schemas/board-task.js";
import { DEFAULT_TASK_CENTER_MAX_CONCURRENT_SESSIONS, openHarnessDatabase } from "./database.js";
import { DATABASE_MIGRATIONS } from "./migrations.js";

function createPre038Database(databasePath: string): DatabaseSync {
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(`
    CREATE TABLE schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    ) STRICT;
  `);
  const record = database.prepare(
    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
  );
  for (const migration of DATABASE_MIGRATIONS) {
    if (migration.version === "038-multi-task-scheduler.sql") break;
    if (migration.disableForeignKeys) database.exec("PRAGMA foreign_keys = OFF");
    try {
      if ("sql" in migration) database.exec(migration.sql);
      else migration.migrate(database);
      record.run(migration.version, Date.now());
    } finally {
      if (migration.disableForeignKeys) database.exec("PRAGMA foreign_keys = ON");
    }
  }
  return database;
}

test("migration 038 clears legacy board_tasks without backfilling sessions, omits origin column, keeps sessions/JSONL untouched, and lists all sessions", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pi-harness-mig038-"));
  const dbPath = join(tempDir, "harness.sqlite");
  const sessionsDir = join(tempDir, "sessions");
  await mkdir(sessionsDir, { recursive: true });

  const now = 1_760_000_000_000;
  const activeWorkspaceId = randomUUID();
  const removedWorkspaceId = randomUUID();
  const activeSessionWithHistory = randomUUID();
  const activeFreshSession = randomUUID();
  const archivedSession = randomUUID();
  const removedWorkspaceSession = randomUUID();
  const legacyTask1 = randomUUID();
  const legacyTask2 = randomUUID();
  const legacyTask3 = randomUUID();

  const jsonlPath = join(sessionsDir, `${activeSessionWithHistory}.jsonl`);
  const originalJsonl = `${JSON.stringify({ id: randomUUID(), seq: 1, sessionId: activeSessionWithHistory, timestamp: now, type: "run.started", data: {} })}\n`;
  await writeFile(jsonlPath, originalJsonl, "utf8");

  const legacyDb = createPre038Database(dbPath);
  try {
    legacyDb
      .prepare(
        `INSERT INTO workspaces (id, root_path, display_name, removed_at, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 0, ?, ?)`,
      )
      .run(activeWorkspaceId, join(tempDir, "repo-a"), "Repo A", now - 10_000, now - 10_000);
    legacyDb
      .prepare(
        `INSERT INTO workspaces (id, root_path, display_name, removed_at, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(removedWorkspaceId, join(tempDir, "repo-b"), "Repo B", now - 500, now - 9_000, now);

    const insertSession = legacyDb.prepare(
      `INSERT INTO sessions (
         id, workspace_id, provider_id, model_id, thinking_level, title, last_seq, archived_at, created_at, updated_at
       ) VALUES (?, ?, 'openai', 'gpt-test', 'medium', ?, ?, ?, ?, ?)`,
    );
    insertSession.run(
      activeSessionWithHistory,
      activeWorkspaceId,
      "排查登录态刷新",
      5,
      null,
      now - 5_000,
      now - 2_000,
    );
    insertSession.run(
      activeFreshSession,
      activeWorkspaceId,
      "New session",
      0,
      null,
      now - 4_000,
      now - 4_000,
    );
    insertSession.run(
      archivedSession,
      activeWorkspaceId,
      "已归档旧会话",
      3,
      now - 1_000,
      now - 8_000,
      now - 1_000,
    );
    insertSession.run(
      removedWorkspaceSession,
      removedWorkspaceId,
      "已移除项目会话",
      2,
      null,
      now - 7_000,
      now - 3_000,
    );

    const insertLegacyTask = legacyDb.prepare(
      `INSERT INTO board_tasks (
         id, workspace_id, session_id, root_run_id, title, objective, status, position, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertLegacyTask.run(
      legacyTask1,
      activeWorkspaceId,
      activeSessionWithHistory,
      randomUUID(),
      "旧卡 1",
      "第一轮",
      "completed",
      0,
      now - 5_000,
      now - 4_000,
    );
    insertLegacyTask.run(
      legacyTask2,
      activeWorkspaceId,
      activeSessionWithHistory,
      randomUUID(),
      "旧卡 2",
      "第二轮",
      "in_progress",
      0,
      now - 3_000,
      now - 2_000,
    );
    insertLegacyTask.run(
      legacyTask3,
      activeWorkspaceId,
      null,
      null,
      "孤立旧草稿",
      "待清理",
      "pending",
      0,
      now - 6_000,
      now - 6_000,
    );
  } finally {
    legacyDb.close();
  }

  const database = openHarnessDatabase(dbPath);
  try {
    // 1. 旧 board_tasks 全部清空，且不为既有 sessions 回填 Task
    assert.equal(database.boardTasks.find(legacyTask1), null);
    assert.equal(database.boardTasks.find(legacyTask2), null);
    assert.equal(database.boardTasks.find(legacyTask3), null);
    assert.deepEqual(database.boardTasks.list({ includeArchived: true }), []);
    assert.equal(database.boardTasks.findBySessionId(activeSessionWithHistory), null);
    assert.equal(database.boardTasks.findBySessionId(activeFreshSession), null);
    assert.equal(database.taskSessions.findBySessionId(activeSessionWithHistory), null);

    // 2. task_sessions 不包含 origin 列，scheduler_context_state 初始行已写入
    const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const taskSessionColumns = (
        verifyDb.prepare("SELECT name FROM pragma_table_info('task_sessions')").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      assert.equal(taskSessionColumns.includes("origin"), false);
      const ctxState = verifyDb
        .prepare("SELECT active_segment_id, compacted_before_seq FROM scheduler_context_state")
        .get() as { active_segment_id: string; compacted_before_seq: number } | undefined;
      assert.equal(ctxState?.active_segment_id, "seg-initial");
      assert.equal(ctxState?.compacted_before_seq, 0);
    } finally {
      verifyDb.close();
    }

    // 3. sessions 原字段未改动，新列默认值正确，且普通会话列表保留全部未归档会话
    const s1 = database.sessions.find(activeSessionWithHistory);
    assert.ok(s1);
    assert.equal(s1.title, "排查登录态刷新");
    assert.equal(s1.lastSeq, 5);
    assert.equal(s1.approvalPolicy, null);
    assert.equal(s1.worktreeState, WorktreeState.NONE);
    assert.equal(s1.worktreePath, null);
    assert.equal(s1.workspaceRoot, join(tempDir, "repo-a"));
    assert.deepEqual(
      database.sessions.list(false).map((session) => session.id),
      [activeSessionWithHistory, activeFreshSession],
    );

    // 4. Session JSONL 零改动
    const jsonlAfter = await readFile(jsonlPath, "utf8");
    assert.equal(jsonlAfter, originalJsonl);

    // 5. worktree workspaceRoot 解析规则
    const wtPath = join(tempDir, "worktrees", activeSessionWithHistory);
    database.sessions.updateWorktree(
      activeSessionWithHistory,
      {
        worktreeBaseRef: "abc1234",
        worktreeBranch: "task/test",
        worktreePath: wtPath,
        worktreeState: WorktreeState.ACTIVE,
      },
      now,
    );
    assert.equal(database.sessions.find(activeSessionWithHistory)?.workspaceRoot, wtPath);

    database.sessions.updateWorktree(
      activeSessionWithHistory,
      { worktreeState: WorktreeState.CONFLICT },
      now + 1,
    );
    assert.equal(database.sessions.find(activeSessionWithHistory)?.workspaceRoot, wtPath);

    database.sessions.updateWorktree(
      activeSessionWithHistory,
      { worktreeState: WorktreeState.MERGED },
      now + 2,
    );
    assert.equal(
      database.sessions.find(activeSessionWithHistory)?.workspaceRoot,
      join(tempDir, "repo-a"),
    );

    // 6. app_settings 新增键默认值与读写
    assert.equal(
      database.appSettings.getTaskCenterMaxConcurrentSessions(),
      DEFAULT_TASK_CENTER_MAX_CONCURRENT_SESSIONS,
    );
    assert.equal(database.appSettings.isTaskCenterHumanExtraSlotEnabled(), true);
    assert.equal(database.appSettings.getSchedulerModel(), null);

    database.appSettings.setTaskCenterMaxConcurrentSessions(6, now);
    database.appSettings.setTaskCenterHumanExtraSlotEnabled(false, now);
    database.appSettings.setSchedulerModel(
      { modelId: "gpt-mini", providerId: "openai", thinkingLevel: ThinkingLevel.LOW },
      now,
    );
    assert.equal(database.appSettings.getTaskCenterMaxConcurrentSessions(), 6);
    assert.equal(database.appSettings.isTaskCenterHumanExtraSlotEnabled(), false);
    assert.deepEqual(database.appSettings.getSchedulerModel(), {
      modelId: "gpt-mini",
      providerId: "openai",
      thinkingLevel: ThinkingLevel.LOW,
    });
    assert.throws(() => database.appSettings.setTaskCenterMaxConcurrentSessions(0, now));
    assert.throws(() => database.appSettings.setTaskCenterMaxConcurrentSessions(13, now));
    database.appSettings.setSchedulerModel(null, now + 1);
    assert.equal(database.appSettings.getSchedulerModel(), null);

    // 7. 关联任务后 sessions.list() 仍然保留该会话（只是有些会话被 task 关联、有些没有）
    const task = database.boardTasks.create({
      approvalPolicy: ApprovalPolicy.FULL_ACCESS,
      createdAt: now,
      id: randomUUID(),
      objective: "继续排查登录态",
      primaryWorkspaceId: activeWorkspaceId,
      status: BoardTaskStatus.PENDING,
      title: "排查登录态",
    });
    database.taskSessions.create({
      createdAt: now,
      sessionId: activeSessionWithHistory,
      taskId: task.id,
    });
    assert.deepEqual(
      database.sessions.list(false).map((session) => session.id),
      [activeSessionWithHistory, activeFreshSession],
    );

    // 8. dispatch_queue 入队、提至队首（满足 position >= 0）、暂停/恢复与取消
    const item1 = database.dispatchQueue.enqueue({
      createdAt: now,
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      payloadJson: JSON.stringify({ prompt: "M1" }),
      sessionId: activeSessionWithHistory,
      source: DispatchSource.SCHEDULER,
      taskId: task.id,
    });
    const item2 = database.dispatchQueue.enqueue({
      createdAt: now + 1,
      deliveryMode: DispatchDeliveryMode.NEW_RUN,
      id: randomUUID(),
      payloadJson: JSON.stringify({ prompt: "M2" }),
      sessionId: activeSessionWithHistory,
      source: DispatchSource.USER_DIRECT,
      taskId: task.id,
    });
    assert.equal(item1.position, 0);
    assert.equal(item2.position, 1);
    assert.equal(
      database.dispatchQueue
        .countPendingBySessionIds([activeSessionWithHistory])
        .get(activeSessionWithHistory),
      2,
    );
    const promoted = database.dispatchQueue.promoteToFront(
      item2.id,
      DispatchPriority.FORCE_NOW,
      now + 2,
    );
    assert.equal(promoted?.position, 0);
    assert.equal(promoted?.priority, DispatchPriority.FORCE_NOW);
    const ordered = database.dispatchQueue.list({ sessionId: activeSessionWithHistory });
    assert.deepEqual(
      ordered.map((item) => [item.id, item.position]),
      [
        [item2.id, 0],
        [item1.id, 1],
      ],
    );
    assert.equal(database.dispatchQueue.pauseAllQueued("daemon_restarted", now + 3), 2);
    assert.equal(database.dispatchQueue.resumePausedByReason("daemon_restarted", now + 4), 2);
    assert.equal(database.dispatchQueue.cancel(item1.id, now + 5), true);
    assert.equal(database.dispatchQueue.find(item1.id)?.status, DispatchQueueStatus.CANCELLED);

    // 9. 跨仓库任务在其中一个 Workspace 软移除后仍可见
    const workspaceC = database.workspaces.create(join(tempDir, "repo-c"), now);
    const crossTask = database.boardTasks.create({
      approvalPolicy: ApprovalPolicy.FULL_ACCESS,
      createdAt: now,
      id: randomUUID(),
      objective: "前后端联调",
      primaryWorkspaceId: removedWorkspaceId,
      status: BoardTaskStatus.IN_PROGRESS,
      title: "跨仓任务",
    });
    const crossSessionC = database.sessions.create({
      createdAt: now,
      id: randomUUID(),
      modelId: "gpt-test",
      providerId: "openai",
      thinkingLevel: ThinkingLevel.MEDIUM,
      title: "C 仓子会话",
      workspaceId: workspaceC.id,
    });
    database.taskSessions.create({
      createdAt: now,
      sessionId: removedWorkspaceSession,
      taskId: crossTask.id,
    });
    database.taskSessions.create({
      createdAt: now,
      sessionId: crossSessionC.id,
      taskId: crossTask.id,
    });
    const visibleIds = new Set(database.boardTasks.list().map((item) => item.id));
    assert.equal(visibleIds.has(crossTask.id), true);
    assert.equal(
      database.boardTasks
        .list({ workspaceId: workspaceC.id })
        .some((item) => item.id === crossTask.id),
      true,
    );

    // 移除仅剩的 workspaceC 后，跨仓任务也不再出现在列表中
    database.workspaces.remove(workspaceC.id, now + 10);
    assert.equal(
      database.boardTasks.list().some((item) => item.id === crossTask.id),
      false,
    );
  } finally {
    database.close();
    await rm(tempDir, { force: true, maxRetries: 5, recursive: true, retryDelay: 50 });
  }
});
