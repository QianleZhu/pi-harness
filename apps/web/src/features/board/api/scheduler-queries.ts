import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  mergeSchedulerMessageHistory,
  type SchedulerMessageHistory,
} from "../utils/scheduler-message-cache";
import {
  getSchedulerMemoryOverview,
  getSchedulerState,
  getSchedulerTraceDay,
  listSchedulerMessages,
  listSchedulerTraceDates,
  readSchedulerMemoryFile,
  type SchedulerMessagePage,
} from "./scheduler-api";

export const SCHEDULER_MESSAGE_PAGE_LIMIT = 50;

export const schedulerQueryKeys = {
  all: ["scheduler"] as const,
  memory: () => [...schedulerQueryKeys.all, "memory"] as const,
  memoryFile: (sourceId: string) => [...schedulerQueryKeys.memory(), "file", sourceId] as const,
  memoryOverview: (journalBefore?: string) =>
    [...schedulerQueryKeys.memory(), "overview", journalBefore ?? "latest"] as const,
  messages: () => [...schedulerQueryKeys.all, "messages"] as const,
  state: () => [...schedulerQueryKeys.all, "state"] as const,
  traceDates: () => [...schedulerQueryKeys.all, "traces", "dates"] as const,
  traceDay: (date: string) => [...schedulerQueryKeys.all, "traces", "day", date] as const,
};

export const schedulerStateQueryOptions = () =>
  queryOptions({
    queryFn: ({ signal }) => getSchedulerState(signal),
    queryKey: schedulerQueryKeys.state(),
  });

export const schedulerMessagesInfiniteQueryOptions = () =>
  infiniteQueryOptions<
    SchedulerMessagePage,
    Error,
    SchedulerMessageHistory,
    ReturnType<typeof schedulerQueryKeys.messages>,
    number | undefined
  >({
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.oldestSeq !== null ? lastPage.oldestSeq : undefined,
    initialPageParam: undefined,
    queryFn: ({ pageParam, signal }) =>
      listSchedulerMessages(
        {
          ...(pageParam === undefined ? {} : { beforeSeq: pageParam }),
          limit: SCHEDULER_MESSAGE_PAGE_LIMIT,
        },
        signal,
      ),
    queryKey: schedulerQueryKeys.messages(),
    structuralSharing: mergeSchedulerMessageHistory,
  });

export const schedulerTraceDatesQueryOptions = () =>
  queryOptions({
    queryFn: ({ signal }) => listSchedulerTraceDates(signal),
    queryKey: schedulerQueryKeys.traceDates(),
  });

export const schedulerTraceDayQueryOptions = (date: string) =>
  queryOptions({
    queryFn: ({ signal }) => getSchedulerTraceDay(date, signal),
    queryKey: schedulerQueryKeys.traceDay(date),
  });

export const schedulerMemoryOverviewQueryOptions = (journalBefore?: string) =>
  queryOptions({
    queryFn: ({ signal }) =>
      getSchedulerMemoryOverview(journalBefore === undefined ? {} : { journalBefore }, signal),
    queryKey: schedulerQueryKeys.memoryOverview(journalBefore),
  });

export const schedulerMemoryFileQueryOptions = (sourceId: string) =>
  queryOptions({
    queryFn: ({ signal }) => readSchedulerMemoryFile(sourceId, signal),
    queryKey: schedulerQueryKeys.memoryFile(sourceId),
  });
