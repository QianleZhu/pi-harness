import { type Static, Type } from "typebox";
import { BoardTaskStatus, WorkspaceIsolationMode } from "../schemas/board-task.js";
import { ApprovalPolicyDtoSchema } from "./app-settings-dto.js";

const NullableApprovalPolicySchema = Type.Union([ApprovalPolicyDtoSchema, Type.Null()]);

const BoardTaskStatusDtoSchema = Type.Union([
  Type.Literal(BoardTaskStatus.PENDING),
  Type.Literal(BoardTaskStatus.QUEUED),
  Type.Literal(BoardTaskStatus.IN_PROGRESS),
  Type.Literal(BoardTaskStatus.WAITING),
  Type.Literal(BoardTaskStatus.CONFIRMATION),
  Type.Literal(BoardTaskStatus.COMPLETED),
]);

const WorkspaceIsolationModeDtoSchema = Type.Union([
  Type.Literal(WorkspaceIsolationMode.AUTO),
  Type.Literal(WorkspaceIsolationMode.SHARED),
  Type.Literal(WorkspaceIsolationMode.WORKTREE),
]);

export const BoardTaskParamsDtoSchema = Type.Object({
  taskId: Type.String({ format: "uuid" }),
});
export type BoardTaskParamsDto = Static<typeof BoardTaskParamsDtoSchema>;

export const BoardTaskListQueryDtoSchema = Type.Object({
  includeArchived: Type.Optional(Type.Boolean()),
  q: Type.Optional(Type.String({ maxLength: 200 })),
  status: Type.Optional(BoardTaskStatusDtoSchema),
  workspaceId: Type.Optional(Type.String({ format: "uuid" })),
});
export type BoardTaskListQueryDto = Static<typeof BoardTaskListQueryDtoSchema>;

export const DeleteBoardTaskQueryDtoSchema = Type.Object({
  confirmDiscardWorktree: Type.Optional(Type.Boolean()),
});
export type DeleteBoardTaskQueryDto = Static<typeof DeleteBoardTaskQueryDtoSchema>;

export const UpdateBoardTaskDtoSchema = Type.Object(
  {
    approvalPolicy: Type.Optional(NullableApprovalPolicySchema),
    archived: Type.Optional(Type.Boolean()),
    confirmDiscardWorktree: Type.Optional(Type.Boolean()),
    isolationMode: Type.Optional(WorkspaceIsolationModeDtoSchema),
    objective: Type.Optional(Type.String({ maxLength: 20_000 })),
    status: Type.Optional(Type.Literal(BoardTaskStatus.COMPLETED)),
    title: Type.Optional(Type.String({ maxLength: 200, minLength: 1 })),
  },
  { minProperties: 1 },
);
export type UpdateBoardTaskDto = Static<typeof UpdateBoardTaskDtoSchema>;

export const ReopenBoardTaskDtoSchema = Type.Object({
  prompt: Type.String({ maxLength: 1_000_000, minLength: 1 }),
  sessionId: Type.Optional(Type.String({ format: "uuid" })),
});
export type ReopenBoardTaskDto = Static<typeof ReopenBoardTaskDtoSchema>;

export const RetryBoardTaskDtoSchema = Type.Object({
  prompt: Type.Optional(Type.String({ maxLength: 1_000_000, minLength: 1 })),
  sessionId: Type.Optional(Type.String({ format: "uuid" })),
});
export type RetryBoardTaskDto = Static<typeof RetryBoardTaskDtoSchema>;

export const StopBoardTaskDtoSchema = Type.Object({
  cancelQueued: Type.Optional(Type.Boolean()),
});
export type StopBoardTaskDto = Static<typeof StopBoardTaskDtoSchema>;

export const TaskCenterEventsQueryDtoSchema = Type.Object({
  afterSeq: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type TaskCenterEventsQueryDto = Static<typeof TaskCenterEventsQueryDtoSchema>;
