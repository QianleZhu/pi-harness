import { queryOptions } from "@tanstack/react-query";
import { getBoardTask, listBoardTasks } from "./board-task-api";

export const boardTaskQueryKeys = {
  all: ["board-tasks"] as const,
  detail: (taskId: string) => [...boardTaskQueryKeys.all, "detail", taskId] as const,
  list: (includeArchived = false) =>
    [...boardTaskQueryKeys.all, "list", includeArchived ? "with-archived" : "active"] as const,
};

export const boardTaskListQueryOptions = (includeArchived = false) =>
  queryOptions({
    queryFn: ({ signal }) => listBoardTasks({ includeArchived }, signal),
    queryKey: boardTaskQueryKeys.list(includeArchived),
  });

export const boardTaskDetailQueryOptions = (taskId: string) =>
  queryOptions({
    queryFn: ({ signal }) => getBoardTask(taskId, signal),
    queryKey: boardTaskQueryKeys.detail(taskId),
  });
