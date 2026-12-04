import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { apiRequest } from "../../../api/request";
import { BoardTaskStatus } from "../constants/board-task";

const TaskSessionSummarySchema = Type.Object({
  latestRunId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  sessionId: Type.String({ minLength: 1 }),
  workspaceId: Type.String({ minLength: 1 }),
});

const DaemonBoardTaskSchema = Type.Object({
  archivedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  attentionReason: Type.Union([Type.String(), Type.Null()]),
  completedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  createdAt: Type.Integer({ minimum: 0 }),
  currentStep: Type.Union([Type.String(), Type.Null()]),
  fileChangeCount: Type.Integer({ minimum: 0 }),
  id: Type.String({ minLength: 1 }),
  objective: Type.String(),
  primaryWorkspaceId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  progress: Type.Union([
    Type.Object({ completed: Type.Integer({ minimum: 0 }), total: Type.Integer({ minimum: 0 }) }),
    Type.Null(),
  ]),
  sessions: Type.Array(TaskSessionSummarySchema),
  status: Type.Union([
    Type.Literal(BoardTaskStatus.PENDING),
    Type.Literal("queued"),
    Type.Literal(BoardTaskStatus.IN_PROGRESS),
    Type.Literal(BoardTaskStatus.WAITING),
    Type.Literal(BoardTaskStatus.CONFIRMATION),
    Type.Literal(BoardTaskStatus.COMPLETED),
  ]),
  title: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
  workspaceName: Type.String({ minLength: 1 }),
});
const DaemonBoardTaskListSchema = Type.Array(DaemonBoardTaskSchema);

type DaemonBoardTask = Static<typeof DaemonBoardTaskSchema>;

export interface BoardTask {
  archivedAt: number | null;
  attentionReason: string | null;
  completedAt: number | null;
  createdAt: number;
  currentStep: string | null;
  fileChangeCount: number;
  id: string;
  objective: string;
  position: number;
  progress: { completed: number; total: number } | null;
  rootRunId: string | null;
  sessionId: string | null;
  status: BoardTaskStatus;
  title: string;
  updatedAt: number;
  workspaceId: string;
  workspaceName: string;
}

export interface CreateBoardTaskInput {
  objective: string;
  title: string;
  workspaceId: string;
}

export interface UpdateBoardTaskInput {
  objective?: string;
  status?: typeof BoardTaskStatus.COMPLETED;
  title?: string;
}

// 临时适配 M1 多会话 BoardTaskVo 响应，避免旧五列看板在 M1-M3 期间运行报错；退出条件：M4 替换为任务中心 UI 时移除。
function adaptLegacyBoardTask(raw: DaemonBoardTask, position: number): BoardTask {
  const latestSession = raw.sessions[0];
  return {
    archivedAt: raw.archivedAt,
    attentionReason: raw.attentionReason,
    completedAt: raw.completedAt,
    createdAt: raw.createdAt,
    currentStep: raw.currentStep,
    fileChangeCount: raw.fileChangeCount,
    id: raw.id,
    objective: raw.objective,
    position,
    progress: raw.progress,
    rootRunId: latestSession?.latestRunId ?? null,
    sessionId: latestSession?.sessionId ?? null,
    status: raw.status === "queued" ? BoardTaskStatus.PENDING : raw.status,
    title: raw.title,
    updatedAt: raw.updatedAt,
    workspaceId: raw.primaryWorkspaceId ?? latestSession?.workspaceId ?? "",
    workspaceName: raw.workspaceName,
  };
}

function readTask(value: unknown): BoardTask {
  if (!Value.Check(DaemonBoardTaskSchema, value)) throw new Error("daemon 返回了无效的看板任务");
  return adaptLegacyBoardTask(value, 0);
}

export async function listBoardTasks(signal?: AbortSignal): Promise<readonly BoardTask[]> {
  const body = (await (
    await apiRequest("/api/board-tasks", signal ? { signal } : undefined)
  ).json()) as unknown;
  if (!Value.Check(DaemonBoardTaskListSchema, body)) {
    throw new Error("daemon 返回了无效的看板任务列表");
  }
  return body.map((task, index) => adaptLegacyBoardTask(task, index));
}

export async function createBoardTask(input: CreateBoardTaskInput): Promise<BoardTask> {
  const response = await apiRequest("/api/board-tasks", {
    body: JSON.stringify(input),
    method: "POST",
  });
  return readTask((await response.json()) as unknown);
}

export async function deleteBoardTask(taskId: string): Promise<void> {
  await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

export async function updateBoardTask(
  taskId: string,
  input: UpdateBoardTaskInput,
): Promise<BoardTask> {
  const response = await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}`, {
    body: JSON.stringify(input),
    method: "PATCH",
  });
  return readTask((await response.json()) as unknown);
}
