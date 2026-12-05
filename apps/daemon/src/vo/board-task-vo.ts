import { type Static, Type } from "typebox";
import { ApprovalPolicyDtoSchema } from "../dto/app-settings-dto.js";
import {
  BoardTaskStatus,
  TaskAttentionKind,
  TaskReportOutcome,
  TaskSessionExecutionStatus,
  TaskSessionSummarySource,
  WorkspaceIsolationMode,
  WorktreeState,
} from "../schemas/board-task.js";
import { type DispatchQueueItemVo, DispatchQueueItemVoSchema } from "./dispatch-queue-vo.js";
import { PendingToolApprovalVoSchema, PendingUserInputVoSchema } from "./session-vo.js";

export { type DispatchQueueItemVo, DispatchQueueItemVoSchema };

const NullableApprovalPolicyVoSchema = Type.Union([ApprovalPolicyDtoSchema, Type.Null()]);

const BoardTaskStatusVoSchema = Type.Union([
  Type.Literal(BoardTaskStatus.PENDING),
  Type.Literal(BoardTaskStatus.QUEUED),
  Type.Literal(BoardTaskStatus.IN_PROGRESS),
  Type.Literal(BoardTaskStatus.WAITING),
  Type.Literal(BoardTaskStatus.CONFIRMATION),
  Type.Literal(BoardTaskStatus.COMPLETED),
]);

const TaskAttentionKindVoSchema = Type.Union([
  Type.Literal(TaskAttentionKind.APPROVAL),
  Type.Literal(TaskAttentionKind.INPUT),
  Type.Literal(TaskAttentionKind.PLAN_REVIEW),
  Type.Literal(TaskAttentionKind.BLOCKED),
  Type.Literal(TaskAttentionKind.FAILED),
  Type.Literal(TaskAttentionKind.ABORTED),
  Type.Literal(TaskAttentionKind.CONFIRMATION),
]);

const WorkspaceIsolationModeVoSchema = Type.Union([
  Type.Literal(WorkspaceIsolationMode.AUTO),
  Type.Literal(WorkspaceIsolationMode.SHARED),
  Type.Literal(WorkspaceIsolationMode.WORKTREE),
]);

const WorktreeStateVoSchema = Type.Union([
  Type.Literal(WorktreeState.NONE),
  Type.Literal(WorktreeState.ACTIVE),
  Type.Literal(WorktreeState.MERGED),
  Type.Literal(WorktreeState.CONFLICT),
  Type.Literal(WorktreeState.CLEANED),
]);

export const TaskSessionVoSchema = Type.Object({
  approvalPolicy: NullableApprovalPolicyVoSchema,
  createdAt: Type.Integer({ minimum: 0 }),
  effectiveApprovalPolicy: ApprovalPolicyDtoSchema,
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
  latestRunId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  pendingInputCount: Type.Integer({ minimum: 0 }),
  queueCount: Type.Integer({ minimum: 0 }),
  roleLabel: Type.Union([Type.String(), Type.Null()]),
  sessionId: Type.String({ format: "uuid" }),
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
  workspaceId: Type.String({ format: "uuid" }),
  workspaceName: Type.String({ minLength: 1 }),
  worktreeBranch: Type.Union([Type.String(), Type.Null()]),
  worktreeState: WorktreeStateVoSchema,
});
export type TaskSessionVo = Static<typeof TaskSessionVoSchema>;

export const BoardTaskVoSchema = Type.Object({
  approvalPolicy: NullableApprovalPolicyVoSchema,
  archivedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  attentionKind: Type.Union([TaskAttentionKindVoSchema, Type.Null()]),
  attentionReason: Type.Union([Type.String(), Type.Null()]),
  completedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  createdAt: Type.Integer({ minimum: 0 }),
  currentStep: Type.Union([Type.String(), Type.Null()]),
  fileChangeCount: Type.Integer({ minimum: 0 }),
  id: Type.String({ format: "uuid" }),
  isolationMode: WorkspaceIsolationModeVoSchema,
  isTitleLocked: Type.Boolean(),
  objective: Type.String(),
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  pendingInputCount: Type.Integer({ minimum: 0 }),
  primaryWorkspaceId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
  progress: Type.Union([
    Type.Object({ completed: Type.Integer({ minimum: 0 }), total: Type.Integer({ minimum: 0 }) }),
    Type.Null(),
  ]),
  queueCount: Type.Integer({ minimum: 0 }),
  sessions: Type.Array(TaskSessionVoSchema),
  status: BoardTaskStatusVoSchema,
  summary: Type.String(),
  summaryUpdatedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  title: Type.String({ minLength: 1 }),
  updatedAt: Type.Integer({ minimum: 0 }),
  workspaceName: Type.String({ minLength: 1 }),
});

export const BoardTaskDetailVoSchema = Type.Object({
  ...BoardTaskVoSchema.properties,
  pendingApprovals: Type.Array(PendingToolApprovalVoSchema),
  pendingInputs: Type.Array(PendingUserInputVoSchema),
  queueItems: Type.Array(DispatchQueueItemVoSchema),
});

export const BoardTaskListVoSchema = Type.Array(BoardTaskVoSchema);
export type BoardTaskVo = Static<typeof BoardTaskVoSchema>;
export type BoardTaskDetailVo = Static<typeof BoardTaskDetailVoSchema>;
