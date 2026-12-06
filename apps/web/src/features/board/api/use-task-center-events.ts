import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { isPlainObject } from "es-toolkit";
import { useEffect } from "react";
import { type BoardTask, isBoardTaskPayload } from "./board-task-api";
import { boardTaskQueryKeys } from "./board-task-queries";
import { dispatchQueueQueryKeys } from "./dispatch-queue-queries";
import {
  isSchedulerMessagePayload,
  isSchedulerStatePayload,
  type SchedulerMessage,
  type SchedulerMessagePage,
  type SchedulerState,
} from "./scheduler-api";
import { schedulerQueryKeys } from "./scheduler-queries";

const RECONNECT_DELAY_MS = 2_000;

interface SharedTaskCenterStream {
  closeTimer: ReturnType<typeof setTimeout> | null;
  lastSeq: number;
  queryClient: QueryClient;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  source: EventSource | null;
  subscribers: number;
}

let sharedStream: SharedTaskCenterStream | null = null;

interface ParsedEnvelope {
  data: unknown;
  seq: number | null;
}

function parseEnvelope(raw: string): ParsedEnvelope {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainObject(parsed)) return { data: null, seq: null };
    const seq = typeof parsed.seq === "number" && Number.isInteger(parsed.seq) ? parsed.seq : null;
    return { data: "data" in parsed ? parsed.data : parsed, seq };
  } catch {
    return { data: null, seq: null };
  }
}

export function upsertSchedulerMessageInCache(
  queryClient: QueryClient,
  message: SchedulerMessage,
): void {
  queryClient.setQueryData<InfiniteData<SchedulerMessagePage, number | undefined>>(
    schedulerQueryKeys.messages(),
    (current) => {
      if (!current || current.pages.length === 0) return current;

      let updatedExisting = false;
      const nextPages = current.pages.map((page) => {
        const index = page.messages.findIndex(
          (item) => item.id === message.id || item.seq === message.seq,
        );
        if (index < 0) return page;
        updatedExisting = true;
        const nextMessages = [...page.messages];
        nextMessages[index] = message;
        nextMessages.sort((left, right) => left.seq - right.seq);
        return {
          ...page,
          messages: nextMessages,
        };
      });

      if (updatedExisting) {
        return { ...current, pages: nextPages };
      }

      const [latestPage, ...olderPages] = current.pages;
      if (!latestPage) return current;
      const merged = [...latestPage.messages, message].sort((left, right) => left.seq - right.seq);
      const oldestSeq = merged[0]?.seq ?? latestPage.oldestSeq;
      return {
        ...current,
        pages: [{ ...latestPage, messages: merged, oldestSeq }, ...olderPages],
      };
    },
  );
}

function patchBoardTaskList(
  queryClient: QueryClient,
  includeArchived: boolean,
  task: BoardTask,
): void {
  queryClient.setQueryData<readonly BoardTask[]>(
    boardTaskQueryKeys.list(includeArchived),
    (current) => {
      if (!current) return current;
      const filtered = current.filter((item) => item.id !== task.id);
      if (!includeArchived && task.archivedAt !== null) {
        return filtered;
      }
      return [task, ...filtered].sort((left, right) => right.updatedAt - left.updatedAt);
    },
  );
}

function removeBoardTaskFromLists(queryClient: QueryClient, taskId: string): void {
  for (const includeArchived of [false, true]) {
    queryClient.setQueryData<readonly BoardTask[]>(
      boardTaskQueryKeys.list(includeArchived),
      (current) => current?.filter((item) => item.id !== taskId),
    );
  }
  queryClient.removeQueries({ queryKey: boardTaskQueryKeys.detail(taskId) });
}

function connectSharedStream(state: SharedTaskCenterStream): void {
  if (state.source !== null || state.subscribers <= 0) return;
  const url =
    state.lastSeq > 0
      ? `/api/task-center/events?afterSeq=${state.lastSeq}`
      : "/api/task-center/events";
  const source = new EventSource(url, { withCredentials: true });
  state.source = source;

  const consumeEvent = (event: MessageEvent<string>): ParsedEnvelope | null => {
    const parsed = parseEnvelope(event.data);
    if (parsed.seq !== null) {
      if (parsed.seq <= state.lastSeq) return null;
      state.lastSeq = parsed.seq;
    }
    return parsed;
  };

  const invalidateQueue = (event: MessageEvent<string>) => {
    if (!consumeEvent(event)) return;
    void state.queryClient.invalidateQueries({ queryKey: dispatchQueueQueryKeys.all });
  };

  source.addEventListener("queue.changed", invalidateQueue);
  source.addEventListener("slots.changed", invalidateQueue);

  source.addEventListener("task.upserted", (event: MessageEvent<string>) => {
    const parsed = consumeEvent(event);
    if (!parsed) return;
    if (isBoardTaskPayload(parsed.data)) {
      patchBoardTaskList(state.queryClient, false, parsed.data);
      patchBoardTaskList(state.queryClient, true, parsed.data);
      void state.queryClient.invalidateQueries({
        queryKey: boardTaskQueryKeys.detail(parsed.data.id),
      });
    } else {
      void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
    }
  });

  source.addEventListener("task.removed", (event: MessageEvent<string>) => {
    const parsed = consumeEvent(event);
    if (!parsed) return;
    if (isPlainObject(parsed.data) && typeof parsed.data.taskId === "string") {
      removeBoardTaskFromLists(state.queryClient, parsed.data.taskId);
    } else {
      void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
    }
  });

  source.addEventListener("attention.changed", (event: MessageEvent<string>) => {
    if (!consumeEvent(event)) return;
    void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
  });

  source.addEventListener("scheduler.state_changed", (event: MessageEvent<string>) => {
    const parsed = consumeEvent(event);
    if (!parsed) return;
    const previous = state.queryClient.getQueryData<SchedulerState>(schedulerQueryKeys.state());
    if (isSchedulerStatePayload(parsed.data)) {
      state.queryClient.setQueryData(schedulerQueryKeys.state(), parsed.data);
      if (previous?.isTyping && !parsed.data.isTyping) {
        void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.traceDates() });
        void state.queryClient.invalidateQueries({
          queryKey: [...schedulerQueryKeys.all, "traces", "day"],
        });
        void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.memory() });
      }
      return;
    }
    if (isPlainObject(parsed.data) && typeof parsed.data.isTyping === "boolean") {
      const nextIsTyping = parsed.data.isTyping;
      state.queryClient.setQueryData<SchedulerState>(schedulerQueryKeys.state(), (current) => ({
        activeSegmentId:
          typeof parsed.data === "object" &&
          parsed.data !== null &&
          "activeSegmentId" in parsed.data &&
          typeof parsed.data.activeSegmentId === "string"
            ? parsed.data.activeSegmentId
            : (current?.activeSegmentId ?? ""),
        isTyping: nextIsTyping,
        latestSeq:
          typeof parsed.data === "object" &&
          parsed.data !== null &&
          "latestSeq" in parsed.data &&
          typeof parsed.data.latestSeq === "number"
            ? parsed.data.latestSeq
            : (current?.latestSeq ?? 0),
      }));
      if (previous?.isTyping && !nextIsTyping) {
        void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.traceDates() });
        void state.queryClient.invalidateQueries({
          queryKey: [...schedulerQueryKeys.all, "traces", "day"],
        });
        void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.memory() });
      }
    } else {
      void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.state() });
    }
  });

  const handleImMessage = (event: MessageEvent<string>) => {
    const parsed = consumeEvent(event);
    if (!parsed) return;
    if (isSchedulerMessagePayload(parsed.data)) {
      upsertSchedulerMessageInCache(state.queryClient, parsed.data);
    } else {
      void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.messages() });
    }
  };

  source.addEventListener("im.message_created", handleImMessage);
  source.addEventListener("im.message_updated", handleImMessage);

  source.addEventListener("snapshot_required", (event: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(event.data) as { currentSeq?: unknown };
      if (typeof parsed.currentSeq === "number" && Number.isInteger(parsed.currentSeq)) {
        state.lastSeq = parsed.currentSeq;
      }
    } catch {
      state.lastSeq = 0;
    }
    void state.queryClient.invalidateQueries({ queryKey: dispatchQueueQueryKeys.all });
    void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
    void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.all });
  });

  source.onerror = () => {
    if (state.source !== source) return;
    source.close();
    state.source = null;
    if (state.subscribers <= 0 || state.reconnectTimer !== null) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connectSharedStream(state);
    }, RECONNECT_DELAY_MS);
  };
}

function tearDownSharedStream(state: SharedTaskCenterStream): void {
  if (state.reconnectTimer !== null) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.source !== null) {
    state.source.close();
    state.source = null;
  }
  if (sharedStream === state) {
    sharedStream = null;
  }
}

/** 订阅全局轻量 Task Center SSE（模块内单连接引用计数），即时同步待执行队列、任务列表与调度 IM。 */
export function useTaskCenterEvents(enabled = true): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    if (sharedStream === null) {
      sharedStream = {
        closeTimer: null,
        lastSeq: 0,
        queryClient,
        reconnectTimer: null,
        source: null,
        subscribers: 0,
      };
    }
    const state = sharedStream;
    state.queryClient = queryClient;
    if (state.closeTimer !== null) {
      clearTimeout(state.closeTimer);
      state.closeTimer = null;
    }
    state.subscribers += 1;
    connectSharedStream(state);

    return () => {
      state.subscribers = Math.max(0, state.subscribers - 1);
      if (state.subscribers === 0 && state.closeTimer === null) {
        state.closeTimer = setTimeout(() => {
          state.closeTimer = null;
          if (state.subscribers === 0) {
            tearDownSharedStream(state);
          }
        }, 500);
      }
    };
  }, [enabled, queryClient]);
}
