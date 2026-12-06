# 任务中心与 Sub Agent 的当前实现

运行核心见 [Sub Agent 核心设计](./Sub-Agent核心设计.md)，会话入口见 [对话中的 Sub Agent](./对话Sub-Agent设计.md)，多任务调度详细技术方案见 [多任务管理与调度技术方案](./多任务管理与调度-技术方案.md)。

## 1. 定位与三层架构

`/board` 是聚合所有 Workspace 的 **IM 任务中心**，采用「顶栏 `调度 | Trace | 记忆` 三态切换 + 左侧任务列表 + 右侧常驻调度 IM / 极简任务详情」布局，不再保留旧五列看板。

任务与会话采用单向 **`1 Task : N Sessions`** 关系：

- **Task（`board_tasks`）** 仅由调度 Agent 创建与维护，Web 不提供手动「新建任务」弹窗。
- **Session（`sessions`）** 不区分创建来源；用户在 `/new` 自建或 `/$chatId` 直聊不会自动创建/关联 Task，全局侧边栏始终保留全部会话入口。

运行时采用三层异步结构，互不阻塞：

```text
第 1 层 · SchedulerService（常驻调度 Agent，全局唯一）
  └─ 仅消费用户 IM 消息，快响应派活与日常对话；维护 Pizza 风格独立记忆与按日 Trace
       │
       ▼ 异步派发目标 / 追加指令
第 2 层 · TaskWorkerService（并发 Task Worker 池，按 Task 隔离上下文）
  └─ 在 <schedulerRoot>/workers/<taskId>.jsonl 独立持久化协调历史；
     附身普通 Session 派发可见消息、等待 1~N 个会话停下、过滤思考链提取纯文本结论并原子推送 IM 卡片
       │
       ▼ 经 SessionSlotScheduler 放行 / 排队
第 3 层 · 普通 Session（SessionService + RunCoordinator + SubAgentTree）
  └─ 保持原样，不挂专用任务 Prompt 或额外汇报工具；子 Agent 仍作为单次 Run 内的执行分支
```

## 2. 状态归约、并发槽位与底层互斥保护

### 2.1 统一确定性状态归约

任务状态与 `attentionKind` 由 `BoardTaskReducer` 跨全部关联 `task_sessions`、所有未解决 `HumanInteractionService` 审批/提问及 `session_dispatch_queue` 统一归约，不再按单条最后事件覆写：

| 状态 | 含义 | 典型触发 |
|---|---|---|
| `pending` | 待开始 | 已创建任务但尚未绑定/启动会话。 |
| `queued` | 排队中 | 关联会话有待执行队列且尚无运行中会话。 |
| `in_progress` | 执行中 | 至少一个关联会话正在运行且无待处理阻塞。 |
| `waiting` | 需处理 | 任一关联会话存在待审批/Plan 确认/提问，或失败/中止/受阻（`attentionKind` 标明细分原因）。 |
| `confirmation` | 待验收 | 全部活动会话结束且已有就绪结果，等待用户确认完成或打回修改。 |
| `completed` | 已完成 | 用户显式确认完成。 |

### 2.2 Task 级并发槽位与待执行队列

- `SessionSlotScheduler` 按**活跃 Task 数量**（`app_settings.task_center_max_concurrent_tasks`，默认 `3`，范围 `1..12`）控制自动调度并发；轮到某个 Task 拿槽时，该 Task 下所有空闲且有 `queued` 队首的 Session 可一起并行启动，单个 Session 内部逐条按序执行并在失败/中止时暂停剩余队列（`prior_run_failed`）。
- 处于 `waiting` / `confirmation` 的未归档任务继续占槽直至确认完成、归档或删除；daemon 重启时未发车的队列自动置为暂停（`daemon_restarted`），由用户一键「全部恢复」或逐条处理。
- 未关联 Task 的普通独立会话，以及用户在 `/$chatId` 对存在待执行队列的任务会话选择「直接发送」或单条「立即执行（`runNow`）」，均不占 Task 槽位。

### 2.3 多 Session 共享目录的底层并发保护

同仓库多 Session 并发统一由底层 Session 工具执行链负责（本期不引入 `git worktree` 派生与分支合并）：

- **同文件写入互斥 + 乐观指纹复查**：`ToolExecutionGuard.fileTails` 进程级按规范化文件路径串行化所有 Session / Sub Agent 的 `edit_file` / `write_file`；执行前由 `RunToolHooks` 复核 SHA-256 文件指纹，若已被其他 Session 修改则拦截报错 `WORKSPACE_CHANGED`，要求重新读取后再改。
- **同工作区 `run_command` 跨 Session 互斥**：`RunToolHooks` 为 `run_command` 生成按规范化 `workspaceRoot` 归一的 `workspace-command:<root>` 互斥键，接入 `ToolExecutionGuard.fileTails`，确保同一目录的构建/测试/安装/Git 命令跨 Session 串行执行（不同工作区仍完全并行，并支持 `AbortSignal` 与超时中止）。

## 3. 持久化与实时同步

- **SQLite**（`apps/daemon/src/storage/migrations.ts`）：
  - `board_tasks`、`task_sessions`、`session_dispatch_queue` 保存任务、多会话关联（含去思考链最新结果摘要 `last_run_result_json`）与待执行队列；
  - `scheduler_messages`、`scheduler_inbox`、`scheduler_context_state` 保存 IM 消息与卡片状态、用户收件箱与调度上下文分段状态。
- **文件系统（`<globalRoot>/scheduler/`，受 `protectedPaths` 保护）**：
  - `SOUL.md`、`memory/user-profile.md`、`memory/_index.md`、`memory/<topic>.md`、`memory/journal/YYYY-MM-DD.md`（Pizza 风格独立长期记忆，支持 SHA-256 乐观锁）；
  - `segments/<segmentId>.jsonl`（调度上下文分段与 Worker 静默 `notice`）、`workers/<taskId>.jsonl`（Task Worker 独立上下文）、`traces/YYYY-MM-DD.jsonl`（按日脱敏 Trace）。
- **全局轻量 SSE**：`GET /api/task-center/events?afterSeq=<n>` 经 `TaskCenterEventBroker` 广播增量事件（`task.upserted`、`task.removed`、`attention.changed`、`queue.changed`、`slots.changed`、`scheduler.state_changed`、`im.message_created`、`im.message_updated`），不推 token delta；前端在 `ChatShell` 单连接订阅并增量 patch TanStack Query 缓存，驱动侧边栏角标与 `/board` 实时刷新。

## 4. 核心 API

| API | 用途 |
|---|---|
| `GET /api/task-center/events` | 全局轻量 SSE 事件流（支持 `afterSeq` 重放与 `snapshot_required` 对齐）。 |
| `GET/PATCH/DELETE /api/board-tasks[/:taskId]` | 查询、编辑/确认完成/归档与删除任务（不暴露手动建任务 `POST`）。 |
| `POST /api/board-tasks/:taskId/{reopen,retry,stop}` | 打回修改、失败重试与停止任务。 |
| `GET/PATCH/DELETE /api/dispatch-queue[/:itemId]`、`POST .../resume-all`、`POST .../run-now` | 查看/编辑/取消待执行队列、重启后全部恢复与单条立即执行。 |
| `GET /api/scheduler/state`、`GET/POST /api/scheduler/messages`、`POST /api/scheduler/cards/:messageId/dismiss` | 读取调度状态、分页拉取/发送 IM 消息与忽略提示卡片。 |
| `GET /api/scheduler/traces/dates`、`GET /api/scheduler/traces/:date` | 读取按日调度 Trace 日期列表与单日轨迹详情。 |
| `GET /api/scheduler/memory`、`GET/PUT/DELETE /api/scheduler/memory/file` | 读取调度记忆概览及按 `expectedRevision` 读写删 Markdown 记忆文件。 |

源码入口：[BoardTaskService](../apps/daemon/src/services/board-task-service.ts)、[SessionSlotScheduler](../apps/daemon/src/services/session-slot-scheduler.ts)、[TaskWorkerService](../apps/daemon/src/services/task-worker-service.ts)、[SchedulerService](../apps/daemon/src/services/scheduler-service.ts)、[RunToolHooks](../packages/agent-runtime/src/run-tool-hooks.ts)、[Web 任务中心](../apps/web/src/features/board/views/board-page.tsx)。
