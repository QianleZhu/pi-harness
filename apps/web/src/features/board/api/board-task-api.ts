import {
  ApprovalPolicy,
  type ApprovalPolicy as ApprovalPolicyValue,
} from "@pi-harness/policy/approval-policy";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { apiRequest } from "../../../api/request";
import {
  BoardTaskStatus,
  TaskAttentionKind,
  TaskReportOutcome,
  TaskSessionExecutionStatus,
  TaskSessionSummarySource,
  WorkspaceIsolationMode,
  WorktreeState,
} from "../constants/board-task";
import { DispatchQueueItemSchema } from "./dispatch-queue-api";

const ApprovalPolicySchema = Type.Union([
  Type.Literal(ApprovalPolicy.REQUEST_APPROVAL),
  Type.Literal(ApprovalPolicy.AUTO_APPROVE),
  Type.Literal(ApprovalPolicy.FULL_ACCESS),
]);
const NullableApprovalPolicySchema = Type.Union([ApprovalPolicySchema, Type.Null()]);

const BoardTaskStatusSchema = Type.Union([
  Type.Literal(BoardTaskStatus.PENDING),
  Type.Literal(BoardTaskStatus.QUEUED),
  Type.Literal(BoardTaskStatus.IN_PROGRESS),
  Type.Literal(BoardTaskStatus.WAITING),
  Type.Literal(BoardTaskStatus.CONFIRMATION),
  Type.Literal(BoardTaskStatus.COMPLETED),
]);

const TaskAttentionKindSchema = Type.Union([
  Type.Literal(TaskAttentionKind.APPROVAL),
  Type.Literal(TaskAttentionKind.INPUT),
  Type.Literal(TaskAttentionKind.PLAN_REVIEW),
  Type.Literal(TaskAttentionKind.BLOCKED),
  Type.Literal(TaskAttentionKind.FAILED),
  Type.Literal(TaskAttentionKind.ABORTED),
  Type.Literal(TaskAttentionKind.CONFIRMATION),
]);

const WorkspaceIsolationModeSchema = Type.Union([
  Type.Literal(WorkspaceIsolationMode.AUTO),
  Type.Literal(WorkspaceIsolationMode.SHARED),
  Type.Literal(WorkspaceIsolationMode.WORKTREE),
]);

const WorktreeStateSchema = Type.Union([
  Type.Literal(WorktreeState.NONE),
  Type.Literal(WorktreeState.ACTIVE),
  Type.Literal(WorktreeState.MERGED),
  Type.Literal(WorktreeState.CONFLICT),
  Type.Literal(WorktreeState.CLEANED),
]);

export const TaskSessionSchema = Type.Object({
  approvalPolicy: NullableApprovalPolicySchema,
  createdAt: Type.Integer({ minimum: 0 }),
  effectiveApprovalPolicy: ApprovalPolicySchema,
  executionStatus: Type.Union([
    Type.Literal(TaskSessionExecutionStatus.IDLE),
    Type.Literal(TaskSessionExecutionStatus.QUEUED),
    Type.Literal(TaskSessionExecutionStatus.RUNNING),
    Type.Literal(TaskSessionExecutionStatus.WAITING),
    Type.Literal(TaskSessionExecutionStatus.READY),
    Type.Literal(TaskSessionExecutionStatus.BLOCKED),
    Type.Literal(TaskSessionExecutionStatus.FAILED),
    Type.Literal(TaskSessionExecutionStatus.ABORTED),
  ]),
  isReadOnlyHint: Type.Boolean(),
  isWorkspaceRemoved: Type.Boolean(),
  lastReportArtifacts: Type.Union([Type.Array(Type.String()), Type.Null()]),
  lastReportOutcome: Type.Union([
    Type.Literal(TaskReportOutcome.READY),
    Type.Literal(TaskReportOutcome.BLOCKED),
    Type.Literal(TaskReportOutcome.WAITING),
    Type.Null(),
  ]),
  latestRunId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  pendingInputCount: Type.Integer({ minimum: 0 }),
  queueCount: Type.Integer({ minimum: 0 }),
  roleLabel: Type.Union([Type.String(), Type.Null()]),
  sessionId: Type.String({ minLength: 1 }),
  summary: Type.String(),
  summarySource: Type.Union([
    Type.Literal(TaskSessionSummarySource.NONE),
    Type.Literal(TaskSessionSummarySource.REPORT),
    Type.Literal(TaskSessionSummarySource.RULE),
    Type.Literal(TaskSessionSummarySource.LLM),
  ]),
  summaryUpdatedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  title: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
  workspaceId: Type.String({ minLength: 1 }),
  workspaceName: Type.String({ minLength: 1 }),
  worktreeBranch: Type.Union([Type.String(), Type.Null()]),
  worktreeState: WorktreeStateSchema,
});

export const BoardTaskSchema = Type.Object({
  approvalPolicy: NullableApprovalPolicySchema,
  archivedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  attentionKind: Type.Union([TaskAttentionKindSchema, Type.Null()]),
  attentionReason: Type.Union([Type.String(), Type.Null()]),
  completedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  createdAt: Type.Integer({ minimum: 0 }),
  currentStep: Type.Union([Type.String(), Type.Null()]),
  fileChangeCount: Type.Integer({ minimum: 0 }),
  id: Type.String({ minLength: 1 }),
  isolationMode: WorkspaceIsolationModeSchema,
  isTitleLocked: Type.Boolean(),
  objective: Type.String(),
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  pendingInputCount: Type.Integer({ minimum: 0 }),
  primaryWorkspaceId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  progress: Type.Union([
    Type.Object({ completed: Type.Integer({ minimum: 0 }), total: Type.Integer({ minimum: 0 }) }),
    Type.Null(),
  ]),
  queueCount: Type.Integer({ minimum: 0 }),
  sessions: Type.Array(TaskSessionSchema),
  status: BoardTaskStatusSchema,
  summary: Type.String(),
  summaryUpdatedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  title: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
  workspaceName: Type.String({ minLength: 1 }),
});

const PendingToolApprovalSchema = Type.Object({
  approvalId: Type.String({ minLength: 1 }),
  createdAt: Type.Integer({ minimum: 0 }),
  expiresAt: Type.Optional(Type.Integer({ minimum: 0 })),
  risk: Type.String(),
  runId: Type.String({ minLength: 1 }),
  sessionId: Type.String({ minLength: 1 }),
  summary: Type.String(),
  target: Type.String(),
  toolName: Type.String({ minLength: 1 }),
});

const PendingUserInputSchema = Type.Object({
  createdAt: Type.Integer({ minimum: 0 }),
  inputId: Type.String({ minLength: 1 }),
  kind: Type.String({ minLength: 1 }),
  questions: Type.Array(Type.Record(Type.String(), Type.Unknown())),
  runId: Type.String({ minLength: 1 }),
  sessionId: Type.String({ minLength: 1 }),
});

export const BoardTaskDetailSchema = Type.Object({
  ...BoardTaskSchema.properties,
  pendingApprovals: Type.Array(PendingToolApprovalSchema),
  pendingInputs: Type.Array(PendingUserInputSchema),
  queueItems: Type.Array(DispatchQueueItemSchema),
});

const BoardTaskListSchema = Type.Array(BoardTaskSchema);

export type TaskSession = Static<typeof TaskSessionSchema>;
export type BoardTask = Static<typeof BoardTaskSchema>;
export type BoardTaskDetail = Static<typeof BoardTaskDetailSchema>;

export interface ListBoardTasksFilter {
  includeArchived?: boolean;
  q?: string;
  status?: BoardTaskStatus;
  workspaceId?: string;
}

export interface UpdateBoardTaskInput {
  approvalPolicy?: ApprovalPolicyValue | null;
  archived?: boolean;
  confirmDiscardWorktree?: boolean;
  isolationMode?: WorkspaceIsolationMode;
  objective?: string;
  status?: typeof BoardTaskStatus.COMPLETED;
  title?: string;
}

export function isBoardTaskPayload(value: unknown): value is BoardTask {
  return Value.Check(BoardTaskSchema, value);
}

function readBoardTask(value: unknown): BoardTask {
  if (!Value.Check(BoardTaskSchema, value)) {
    throw new Error("daemon 返回了无效的任务数据");
  }
  return value;
}

function readBoardTaskDetail(value: unknown): BoardTaskDetail {
  if (!Value.Check(BoardTaskDetailSchema, value)) {
    throw new Error("daemon 返回了无效的任务详情数据");
  }
  return value;
}

export async function listBoardTasks(
  filter: ListBoardTasksFilter = {},
  signal?: AbortSignal,
): Promise<readonly BoardTask[]> {
  const params = new URLSearchParams();
  if (filter.includeArchived) params.set("includeArchived", "true");
  if (filter.q) params.set("q", filter.q);
  if (filter.status) params.set("status", filter.status);
  if (filter.workspaceId) params.set("workspaceId", filter.workspaceId);
  const query = params.toString();
  const body = (await (
    await apiRequest(
      query ? `/api/board-tasks?${query}` : "/api/board-tasks",
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  if (!Value.Check(BoardTaskListSchema, body)) {
    throw new Error("daemon 返回了无效的任务列表");
  }
  return body;
}

export async function getBoardTask(taskId: string, signal?: AbortSignal): Promise<BoardTaskDetail> {
  const body = (await (
    await apiRequest(
      `/api/board-tasks/${encodeURIComponent(taskId)}`,
      signal ? { signal } : undefined,
    )
  ).json()) as unknown;
  return readBoardTaskDetail(body);
}

export async function updateBoardTask(
  taskId: string,
  input: UpdateBoardTaskInput,
): Promise<BoardTask> {
  const response = await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}`, {
    body: JSON.stringify(input),
    method: "PATCH",
  });
  return readBoardTask((await response.json()) as unknown);
}

export async function reopenBoardTask(
  taskId: string,
  input: { prompt: string; sessionId?: string },
): Promise<BoardTaskDetail> {
  const response = await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}/reopen`, {
    body: JSON.stringify(input),
    method: "POST",
  });
  return readBoardTaskDetail((await response.json()) as unknown);
}

export async function retryBoardTask(
  taskId: string,
  input?: { prompt?: string; sessionId?: string },
): Promise<BoardTaskDetail> {
  const response = await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}/retry`, {
    body: JSON.stringify(input ?? {}),
    method: "POST",
  });
  return readBoardTaskDetail((await response.json()) as unknown);
}

export async function stopBoardTask(
  taskId: string,
  input?: { cancelQueued?: boolean },
): Promise<BoardTaskDetail> {
  const response = await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}/stop`, {
    body: JSON.stringify(input ?? {}),
    method: "POST",
  });
  return readBoardTaskDetail((await response.json()) as unknown);
}

export async function deleteBoardTask(
  taskId: string,
  options?: { confirmDiscardWorktree?: boolean },
): Promise<void> {
  const query = options?.confirmDiscardWorktree ? "?confirmDiscardWorktree=true" : "";
  await apiRequest(`/api/board-tasks/${encodeURIComponent(taskId)}${query}`, {
    method: "DELETE",
  });
}
