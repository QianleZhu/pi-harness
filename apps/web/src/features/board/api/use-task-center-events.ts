import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { boardTaskQueryKeys } from "./board-task-queries";
import { dispatchQueueQueryKeys } from "./dispatch-queue-queries";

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

function parseEventSeq(raw: string): number | null {
  try {
    const parsed = JSON.parse(raw) as { seq?: unknown };
    return typeof parsed.seq === "number" && Number.isInteger(parsed.seq) ? parsed.seq : null;
  } catch {
    return null;
  }
}

function connectSharedStream(state: SharedTaskCenterStream): void {
  if (state.source !== null || state.subscribers <= 0) return;
  const url =
    state.lastSeq > 0
      ? `/api/task-center/events?afterSeq=${state.lastSeq}`
      : "/api/task-center/events";
  const source = new EventSource(url, { withCredentials: true });
  state.source = source;

  const trackSeq = (event: MessageEvent<string>): boolean => {
    const seq = parseEventSeq(event.data);
    if (seq === null) return true;
    if (seq <= state.lastSeq) return false;
    state.lastSeq = seq;
    return true;
  };

  const invalidateQueue = (event: MessageEvent<string>) => {
    if (!trackSeq(event)) return;
    void state.queryClient.invalidateQueries({ queryKey: dispatchQueueQueryKeys.all });
  };

  const invalidateTasks = (event: MessageEvent<string>) => {
    if (!trackSeq(event)) return;
    void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.list() });
  };

  source.addEventListener("queue.changed", invalidateQueue);
  source.addEventListener("slots.changed", invalidateQueue);
  source.addEventListener("task.upserted", invalidateTasks);
  source.addEventListener("task.removed", invalidateTasks);
  source.addEventListener("attention.changed", invalidateTasks);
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
    void state.queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.list() });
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

/** 订阅全局轻量 Task Center SSE（模块内单连接引用计数），即时同步待执行队列与任务状态。 */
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
