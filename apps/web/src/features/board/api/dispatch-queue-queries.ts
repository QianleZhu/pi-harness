import { queryOptions } from "@tanstack/react-query";
import { type DispatchQueueQueryFilter, listDispatchQueue } from "./dispatch-queue-api";

export const dispatchQueueQueryKeys = {
  all: ["dispatch-queue"] as const,
  bySession: (sessionId: string) => [...dispatchQueueQueryKeys.all, "session", sessionId] as const,
  byTask: (taskId: string) => [...dispatchQueueQueryKeys.all, "task", taskId] as const,
  list: (filter: DispatchQueueQueryFilter = {}) =>
    [
      ...dispatchQueueQueryKeys.all,
      "list",
      filter.sessionId ?? null,
      filter.taskId ?? null,
      filter.includeResolved ?? false,
    ] as const,
};

export function dispatchQueueQueryOptions(filter: DispatchQueueQueryFilter = {}) {
  return queryOptions({
    queryFn: ({ signal }) => listDispatchQueue(filter, signal),
    queryKey:
      filter.sessionId !== undefined && filter.taskId === undefined && !filter.includeResolved
        ? dispatchQueueQueryKeys.bySession(filter.sessionId)
        : filter.taskId !== undefined && filter.sessionId === undefined && !filter.includeResolved
          ? dispatchQueueQueryKeys.byTask(filter.taskId)
          : dispatchQueueQueryKeys.list(filter),
  });
}
