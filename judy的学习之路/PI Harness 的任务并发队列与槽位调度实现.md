# PI Harness 的任务并发队列与槽位调度：一个任务的前世今生

在 PI Harness 里，多任务调度没有后台轮询，也没有定时器。如果把所有细节剥掉，它的心脏就一句话：

```text
消息入队 → pump() 扫空槽 → 有空槽就占槽启动 → 状态变化 / Run 结束 → 再调 pump()
```

为了把整套设计讲清楚，我们不堆概念表，直接跟着 **任务 A** 和 **任务 B** 走完它们从出生、排队、插队、等人到释放槽位的一生。

---

## 开场设定

假设你在设置页把 **最大并发任务数（`maxConcurrentTasks`）设为 `1`**（默认 `3`，范围 `1..12`）。

现在有两个任务：
- **任务 A（改登录页）**：拆成前端 `A-FE` 和后端 `A-BE` 两个会话。
- **任务 B（修支付回调）**：只有 1 个会话 `B-S1`，先后派了 `M1`、`M2`、`M3` 三条消息。

> 早期方案是按 Session 计数并发，还带一个 `+1` 人工应急槽；现在的实现改为 **按 Task 计数**，取消了 `+1` 槽位。槽位本身在内存里就是一个 `activeTaskIds: Set<string>`。

---

## 第一幕：任务 A 拿槽发车（快路径 + 同任务并行）

调度把第一条消息派给 `A-FE`，进入统一入口 [enqueueOrDeliver()](../apps/daemon/src/services/session-slot-scheduler.ts#L350)。

此时 `activeTaskIds` 是空的（`0 < 1`），`A-FE` 也没有积压消息，于是走 **空队列快路径**，不用先入队再等 `pump()`：

```ts
if (!this.isClosed && canStartUnderPause && canAcquireTaskSlot) {
  this.activeTaskIds.add(taskId);                          // 1. 占住 1 个 Task 槽位
  this.registerActiveTaskSession(taskId, request.sessionId); // 2. 登记活动 Session
  const accepted = await this.sessionOps.startRun(request.sessionId, normalizedInput);
  return { runId: accepted.runId, status: SessionRunDispatchStatus.STARTED, title: accepted.title };
}
```

这里有一个很细的并发保护：**`launchToken`**。`startRun()` 是异步的，在它真正把 `A-FE` 写进 `SessionService.activeSessionIds` 之前，如果同时再来一个请求或 `pump()`，就可能把 `A-FE` 拉起两次。所以启动前会同步生成一枚独一无二的 `Symbol` 放进 `launchingTokens`：
- `isSessionBusy()` 同时检查 `launchingTokens` 和 `activeSessionIds`。
- `catch` / `finally` 清理时必须核对 `=== launchToken`，防止上一轮慢一步的收尾误删新一轮的锁。

紧接着，`A-BE` 也收到派发。虽然 `activeTaskIds.size` 已经是 `1`，但 `activeTaskIds.has(A)` 为 `true`——**槽位按 Task 算，不按 Session 算**。所以 `A-BE` 直接复用任务 A 的槽位，和 `A-FE` 并行跑起来。

---

## 第二幕：任务 B 满额排队，顺便认识三条“旁路”

任务 A 跑着跑着，调度又把 `M1`（带着报错截图附件）、`M2`、`M3` 派给了 `B-S1`。此时 `activeTaskIds` 已满，三条消息不会启动，而是写入 SQLite 的 `session_dispatch_queue` 表（`status = 'queued'`，`position` 分别是 `0`、`1`、`2`，**完整保留附件 base64**），再通过 SSE 把 `queue.changed` 和 `slots.changed` 推给前端。

如果这时你想和 Agent 随便聊两句，不会被任务 A 卡死。调度器留了 **三条不占槽旁路**：

1. **普通独立会话**（未关联任何 Task）：始终直接执行，不进队列。
2. **在任务会话里手动「直接发送（`send_now`）」**：`B-S1` 输入框上方会展示当前排队消息，你可以选 **「跟在后面（`append`）」** 排到 `M3` 后头，也可以选 **「直接发送（`send_now`）」** 立刻跑一轮——它会记在 `directRunSessions` 里，不占槽位，原队列 `M1`、`M2`、`M3` 原封不动留着等它结束。
3. **对单条排队项点「立即执行（`runNow`）」**：就是下面第三幕要讲的插曲。

---

## 第三幕：等不及 `M3`，点下「立即执行」

`M3` 排在最后，但线上告警很急，你决定不等任务 A，直接对 `M3` 点 **「立即执行」**（[runNow()](../apps/daemon/src/services/session-slot-scheduler.ts#L641-L724)）。

这里踩到了我们讨论中 **拍板改掉的第二个设计**：
- **原来的做法**：调 `promoteToFront()` 把 `M3` 挪到 `position = 0`、改 `priority = 'force_now'`，还把任务 B 塞进 `activeTaskIds` 占槽。
- **改后的做法**：点立即执行说明用户很着急，**就应该把它单独拎出来直接跑，不管队列，全程也不跟槽位发生关系**。

现在的 `runNow(M3)` 只做这几件事：
- 如果 `B-S1` 正在跑，直接返回 `409`（提示“该会话正在运行中，请等待当前轮完成后自动继续”）。
- 不调 `promoteToFront()`，不碰 `M1`、`M2` 的 `position`、`priority`、`status`。
- 只把 `M3` 标成 `dispatched`，把 `B-S1` 同时登记到 `directRunSessions` 和 `detachedRunSessions`，**不加进 `activeTaskIds`**，直接 `startRun()`。
- 如果 `startRun()` 启动前就抛错，只把 `M3` 恢复回原来的 `status`、`pauseReason` 和附件 `data`，绝不暂停旁边的 `M1`、`M2`。
- `M3` 跑完后，`onSessionRunFinished()` 看到 `detachedRunSessions` 命中，**既不顺延 `M1`，失败时也不暂停 `M1`/`M2`，也不碰 `activeTaskIds`**。

> **这里差点掉进一个隐蔽的坑——反向抢槽**：`M3` 跑到一半弹出审批，或者跑完进入 `waiting` / `confirmation` 时，`BoardTaskService` 会回调 `syncTaskSlot(B)`。改造前 `syncTaskSlot` 只要看到任务处于待判定状态就会 `activeTaskIds.add(B)`，结果没拿槽的 `runNow` 和 `send_now` 跑完反而偷偷霸占了槽位！
>
> 解法很简单：给 `syncTaskSlot(taskId, options)` 加上 `allowAcquire` 开关，**默认 `false`（只负责保持或释放已有槽位，绝不凭空加槽）**；只有用户把已归档任务“恢复归档”时，才显式传 `allowAcquire: true`。

*(注：如果任务 B **本来** 就因正常调度占着槽，`runNow` 不会把人家原本的槽位删掉；`promoteToFront` 仓库方法因旧迁移测试 `migration-038.test.ts` 直接引用，保留未删。)*

---

## 第四幕：任务 A 停下来等你审批、跑完待验收——槽位为什么还不放？

视线切回任务 A。`A-FE` 执行命令时停下来等你点审批，另一边 `A-BE` 已经跑完收工。

这里对应我们讨论中 **拍板改掉的第一个设计**：
- **原来的做法**：当一个 Task 下所有执行都卡在审批或提问上时，提前释放槽位让任务 B 进来，等你点批准后再重新抢槽。
- **改后的做法**：**停下来等人本来就是任务运行过程的一部分。** 如果没完成就放新任务进来，待处理任务会越积越多，并发上限形同虚设。

所以我们删掉了中途释放槽位的 `checkHumanWaitRelease` / `acquireForResume`，改成一条直白的规则（[shouldHoldTaskSlotForRecord()](../apps/daemon/src/services/session-slot-scheduler.ts#L1126-L1134)）：

```ts
private shouldHoldTaskSlotForRecord(task: BoardTaskRecord): boolean {
  if (task.archivedAt !== null || task.status === BoardTaskStatus.COMPLETED) {
    return false; // 只有确认完成或归档（以及删除）才放槽
  }
  if (task.status === BoardTaskStatus.WAITING || task.status === BoardTaskStatus.CONFIRMATION) {
    return true;  // 待审批 / 提问 / 计划确认 / 失败 / 中止 / 受阻 / 待验收 → 继续占槽
  }
  return this.hasPriorRunFailedPausedItems(task.id);
}
```

你批准了命令，`A-FE` 继续跑完。后台 Promise 结束时，三个在 [create-server.ts](../apps/daemon/src/server/create-server.ts#L185-L302) 接好的回调依次工作：

1. **记终态**：`RUN_COMPLETED` / `RUN_FAILED` / `RUN_ABORTED` 事件落地后，调 `slotScheduler.recordRunTerminalEvent(event)` 记在 `lastRunOutcomeBySession`。
2. **清占用**：[trackBackgroundTask()](../apps/daemon/src/services/session-service.ts#L1252-L1263) 的 `finally` 先把 `A-FE` 从 `activeSessionIds` 删掉，再调 `onRunSettled`。
3. **做收尾**：[onSessionRunFinished()](../apps/daemon/src/services/session-slot-scheduler.ts#L742-L802) 接手：
   - 如果 `completed` 且 `A-FE` 还有下一条 `queued`，**原地顺延**启动下一条；
   - 如果 `failed` / `aborted`，只把 `A-FE` 剩下的 `queued` 暂停成 `prior_run_failed`，绝不影响并行的 `A-BE`。

> **这里也踩过一个归约坑**：Session 失败后，如果它后面还有被暂停的 `prior_run_failed` 项（`pendingQueueCount > 0`），原来的 `reduceTaskSessionExecutionStatus()` 会因为 `pendingQueueCount > 0` 判断排在前面，把失败会话误判成 `QUEUED`，掩盖了 `waiting` 状态。我们在 [board-task-reducer.ts](../apps/daemon/src/utils/board-task-reducer.ts#L63-L80) 把 `FAILED` 和 `ABORTED` 的优先级提到了 `pendingQueueCount > 0` 之前。

现在 `A-FE` 和 `A-BE` 都正常结束了，任务 A 进入 **`confirmation`（待验收）**。虽然 `onSessionRunFinished()` 调了 `reconcileTaskSlotMembership(A)` 和 `pump()`，但因为你还没点确认完成，任务 A **继续占着槽位**，任务 B 依然安静排队。

---

## 第五幕：你点下「确认完成」，`pump()` 把任务 B 拉起来

你看完任务 A 的改动，满意地点下 **「确认完成」**（归档或删除走同一条路）。

[BoardTaskService.update()](../apps/daemon/src/services/board-task-service.ts#L558-L562) 通知 `syncTaskSlot(A)`：

```ts
public syncTaskSlot(taskId: string, options: TaskSlotSyncOptions = {}): boolean {
  if (this.isClosed) return false;
  const changed = this.reconcileTaskSlotMembership(taskId, options);
  if (!changed) return false;
  this.publishSlotsChanged();
  if (!this.activeTaskIds.has(taskId)) {
    this.pump(); // 任务 A 刚腾出槽位，立刻扫等待队列！
  }
  return true;
}
```

[pump()](../apps/daemon/src/services/session-slot-scheduler.ts#L826-L890) 开始扫描：
1. **先补发已持槽任务**：如果 `activeTaskIds` 里还有别的任务下面挂着新空闲的 `queued` 会话，先并行拉起。
2. **再分空槽给排队任务**：把剩下的排队任务按 `(最高优先级, 最早 createdAt)` 排序（队首是 `paused` 的会话直接跳过，不越队）。看到现在 `0 < 1` 有空槽，立刻把 **任务 B** 放进 `activeTaskIds`，把任务 B 下所有空闲可执行会话一起启动。

拉起 `M1` 的 [launchQueuedTaskItem()](../apps/daemon/src/services/session-slot-scheduler.ts#L953-L990) 分两步写库：
1. **先占位**：把 `M1` 标为 `status = 'dispatched'`，防止并发 `pump()` 重复拾取，但保留完整附件 base64；
2. **成功后再瘦身**：`startRun()` 返回 `runId` 后，写回 `dispatchedRunId`，同时剥离附件 base64 节省 SQLite 体积。

`M1` 跑完 `completed` → `onSessionRunFinished()` 自动顺延启动 `M2` → `M2` 跑完进入 `confirmation` → 你点确认完成 → `syncTaskSlot(B)` 释放槽位 → `pump()` 拉起任务 C。**这就是一个任务完整的前世今生。**

*(除了放槽和 Run 结束，调大 `maxConcurrentTasks`、取消暂停项、重启后点「全部恢复」、新消息入队，也都会顺手调一次 `pump()`。)*

---

## 尾声：如果中途 daemon 突然重启了？

如果任务 B 还在排队时 daemon 崩了或重启了，[recoverOnStartup()](../apps/daemon/src/services/session-slot-scheduler.ts#L289-L312) 会立刻拉起三道保险：

- **`queuePaused`**：只要发现重启前遗留的 `queued` 记录，就把它们批量改成 `paused (daemon_restarted)`，并置 `queuePaused = true`，防止重启瞬间无人值守自动跑命令、改文件。
- **`pausedRestartCount`**：记录还有多少条 `daemon_restarted` 项，供前端卡片展示，等你点「全部恢复」（`resumeAllPaused()`）才解锁并调 `pump()`（暂停期间仍允许单条 `runNow` 和独立直聊）。
- **`isClosed`**：daemon 正在关闭时 `close()` 把它置 `true` 并清空内存集合，挡住关停瞬间的误发车与误改库。

同时 `restoreDecisionTaskSlots()` 会把重启前未归档的 `waiting` / `confirmation` 任务重新放回 `activeTaskIds`。

> **一个已知边界**：本次没新增 SQLite 字段，所以重启后 `recoverOnStartup()` 只看 `board_tasks` 表里的 `waiting` / `confirmation` 状态，无法区分它重启前是正常调度还是 `runNow` 跑出来的。后续如果真需要跨重启区分，再加持久化标记即可。

---

## 写测试时顺手踩过的两个小坑

1. **`database is not open`**：为了让单测走真实的 `BoardTaskService` 归约，我们把测试里的 `finishRun` 改成了 `async`，结果 HTTP 路由用例漏了一个 `await`，`finally` 先把 SQLite 关了。
2. **`CHECK constraint failed: json_valid(payload_json)`**：测 `runNow` 启动前抛错回滚时，直接往库里塞 `"{invalid-json"`，在 `enqueue()` 阶段就被 SQLite 约束拦住了。后来改成给测试 harness 加 `failNextStartRun(error)`，更真实地覆盖了异步 `startRun()` 失败回滚与附件 `data` 保留。

---

## 顺着故事读源码

- 回调接线：[create-server.ts](../apps/daemon/src/server/create-server.ts#L185-L306)
- 调度核心：[session-slot-scheduler.ts](../apps/daemon/src/services/session-slot-scheduler.ts)（`enqueueOrDeliver` [L350](../apps/daemon/src/services/session-slot-scheduler.ts#L350) · `runNow` [L641](../apps/daemon/src/services/session-slot-scheduler.ts#L641) · `onSessionRunFinished` [L742](../apps/daemon/src/services/session-slot-scheduler.ts#L742) · `syncTaskSlot` [L810](../apps/daemon/src/services/session-slot-scheduler.ts#L810) · `pump` [L826](../apps/daemon/src/services/session-slot-scheduler.ts#L826) · `launchQueuedTaskItem` [L953](../apps/daemon/src/services/session-slot-scheduler.ts#L953)）
- 后台收尾：[session-service.ts](../apps/daemon/src/services/session-service.ts#L1252-L1263)
- 状态归约与放槽通知：[board-task-reducer.ts](../apps/daemon/src/utils/board-task-reducer.ts#L63-L80) · [board-task-service.ts](../apps/daemon/src/services/board-task-service.ts#L558-L562)
- 完整单测：[session-slot-scheduler.test.ts](../apps/daemon/src/services/session-slot-scheduler.test.ts)
- 设计文档：[初始方案](../docs/多任务管理与调度-初始方案.md) · [技术方案](../docs/多任务管理与调度-技术方案.md) · [实施待办清单](../docs/多任务管理与调度-实施待办清单.md)
