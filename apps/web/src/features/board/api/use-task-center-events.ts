import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { isPlainObject } from "es-toolkit";
import { useEffect } from "react";
import {
  type SchedulerMessageHistory,
  selectLatestSchedulerMessage,
} from "../utils/scheduler-message-cache";
import { type BoardTask, type BoardTaskDetail, isBoardTaskPayload } from "./board-task-api";
import { boardTaskQueryKeys } from "./board-task-queries";
import { dispatchQueueQueryKeys } from "./dispatch-queue-queries";
import {
  isSchedulerMessagePayload,
  isSchedulerStatePayload,
  type SchedulerMessage,
  type SchedulerState,
} from "./scheduler-api";
import { schedulerQueryKeys } from "./scheduler-queries";

const RECONNECT_DELAY_MS = 2_000;
const STALE_CONNECTION_TIMEOUT_MS = 45_000;

interface SharedTaskCenterStream {
  closeTimer: ReturnType<typeof setTimeout> | null;
  lastSeq: number | null;
  onSessionListChanged: () => Promise<void>;
  queryClient: QueryClient;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  source: EventSource | null;
  staleTimer: ReturnType<typeof setTimeout> | null;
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

/** 将已落库的 IM 气泡或卡片即时更新到历史记录中的原位置。 */
export function upsertSchedulerMessageInCache(
  queryClient: QueryClient,
  message: SchedulerMessage,
  isUpdate = false,
): void {
  const queryKey = schedulerQueryKeys.messages();
  const snapshot = queryClient.getQueryData<SchedulerMessageHistory>(queryKey);
  if (!snapshot) {
    // 首屏尚无历史基线，请求一份包含这条已落库消息的快照。
    void queryClient.cancelQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey });
    return;
  }
  queryClient.setQueryData<SchedulerMessageHistory>(
    queryKey,
    (current) => {
      if (!current || current.pages.length === 0) return current;

      let updatedExisting = false;
      const nextPages = current.pages.map((page) => {
        const index = page.messages.findIndex(
          (item) => item.id === message.id || item.seq === message.seq,
        );
        const existing = page.messages[index];
        if (!existing) return page;
        updatedExisting = true;
        const nextMessages = [...page.messages];
        nextMessages[index] = selectLatestSchedulerMessage(existing, message);
        return {
          ...page,
          messages: nextMessages,
        };
      });

      if (updatedExisting) {
        return { ...current, pages: nextPages };
      }
      // 未载入的旧卡片在翻到对应历史页时会随快照返回。
      if (isUpdate) return current;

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

/** 更新任务列表，并接续被增量事件打断的全量快照请求。 */
function patchBoardTaskList(
  queryClient: QueryClient,
  includeArchived: boolean,
  task: BoardTask,
): void {
  const queryKey = boardTaskQueryKeys.list(includeArchived);
  const wasFetching = queryClient.isFetching({ queryKey }) > 0;
  void queryClient.cancelQueries({ queryKey });
  if (queryClient.getQueryData(queryKey) === undefined) {
    void queryClient.invalidateQueries({ queryKey });
    return;
  }
  queryClient.setQueryData<readonly BoardTask[]>(
    queryKey,
    (current) => {
      if (!current) return current;
      if (!includeArchived && task.archivedAt !== null) {
        return current.filter((item) => item.id !== task.id);
      }
      // 会话进度只替换所属任务，保留其他行的状态和位置。
      const index = current.findIndex((item) => item.id === task.id);
      return index === -1 ? [task, ...current] : current.with(index, task);
    },
  );
  if (wasFetching) void queryClient.invalidateQueries({ queryKey });
}

function removeBoardTaskFromLists(queryClient: QueryClient, taskId: string): void {
  for (const includeArchived of [false, true]) {
    const queryKey = boardTaskQueryKeys.list(includeArchived);
    const wasFetching = queryClient.isFetching({ queryKey }) > 0;
    void queryClient.cancelQueries({ queryKey });
    if (queryClient.getQueryData(queryKey) === undefined) {
      void queryClient.invalidateQueries({ queryKey });
      continue;
    }
    queryClient.setQueryData<readonly BoardTask[]>(
      queryKey,
      (current) => current?.filter((item) => item.id !== taskId),
    );
    if (wasFetching) void queryClient.invalidateQueries({ queryKey });
  }
  queryClient.removeQueries({ queryKey: boardTaskQueryKeys.detail(taskId) });
}

function clearStaleTimer(state: SharedTaskCenterStream): void {
  if (state.staleTimer !== null) {
    clearTimeout(state.staleTimer);
    state.staleTimer = null;
  }
}

/** 从 SSE 已建立后的 HTTP 快照补齐首连或重连缺口。 */
function refreshTaskCenterSnapshots(state: SharedTaskCenterStream): void {
  const { queryClient } = state;
  for (const queryKey of [dispatchQueueQueryKeys.all, boardTaskQueryKeys.all, schedulerQueryKeys.all]) {
    void queryClient.cancelQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey });
  }
  void state.onSessionListChanged();
}

function connectSharedStream(state: SharedTaskCenterStream): void {
  if (state.source !== null || state.subscribers <= 0) return;
  const url =
    state.lastSeq !== null
      ? `/api/task-center/events?afterSeq=${state.lastSeq}`
      : "/api/task-center/events";
  const source = new EventSource(url, { withCredentials: true });
  state.source = source;

  const scheduleReconnect = () => {
    if (state.source !== source) return;
    clearStaleTimer(state);
    source.close();
    state.source = null;
    if (state.subscribers <= 0 || state.reconnectTimer !== null) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connectSharedStream(state);
    }, RECONNECT_DELAY_MS);
  };

  const markConnectionAlive = () => {
    if (state.source !== source) return;
    clearStaleTimer(state);
    state.staleTimer = setTimeout(scheduleReconnect, STALE_CONNECTION_TIMEOUT_MS);
  };

  markConnectionAlive();

  source.onopen = () => {
    markConnectionAlive();
  };

  source.onmessage = () => {
    markConnectionAlive();
  };

  source.addEventListener("connected", (event: MessageEvent<string>) => {
    markConnectionAlive();
    try {
      const parsed = JSON.parse(event.data) as { currentSeq?: unknown };
      if (typeof parsed.currentSeq === "number" && Number.isInteger(parsed.currentSeq)) {
        state.lastSeq = Math.max(state.lastSeq ?? 0, parsed.currentSeq);
      }
    } catch {
      if (state.lastSeq === null) state.lastSeq = 0;
    }
    refreshTaskCenterSnapshots(state);
  });

  const consumeEvent = (event: MessageEvent<string>): ParsedEnvelope | null => {
    markConnectionAlive();
    const parsed = parseEnvelope(event.data);
    if (parsed.seq !== null) {
      if (state.lastSeq !== null && parsed.seq <= state.lastSeq) return null;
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
      const task = parsed.data;
      const queryKey = boardTaskQueryKeys.detail(task.id);
      // 详情共有字段与列表同时更新，额外的待办和队列字段随后从接口补齐。
      void state.queryClient.cancelQueries({ queryKey });
      state.queryClient.setQueryData<BoardTaskDetail>(queryKey, (current) =>
        current ? { ...current, ...task } : current,
      );
      void state.queryClient.invalidateQueries({ queryKey });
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

  source.addEventListener("session.created", (event: MessageEvent<string>) => {
    if (consumeEvent(event)) void state.onSessionListChanged();
  });

  source.addEventListener("attention.changed", (event: MessageEvent<string>) => {
    // 同一次变化已随 task.upserted 更新对应任务和详情。
    consumeEvent(event);
  });

  source.addEventListener("scheduler.state_changed", (event: MessageEvent<string>) => {
    const parsed = consumeEvent(event);
    if (!parsed) return;
    const previous = state.queryClient.getQueryData<SchedulerState>(schedulerQueryKeys.state());
    if (isSchedulerStatePayload(parsed.data)) {
      void state.queryClient.cancelQueries({ queryKey: schedulerQueryKeys.state() });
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
      upsertSchedulerMessageInCache(
        state.queryClient,
        parsed.data,
        event.type === "im.message_updated",
      );
    } else {
      void state.queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.messages() });
    }
  };

  source.addEventListener("im.message_created", handleImMessage);
  source.addEventListener("im.message_updated", handleImMessage);

  source.addEventListener("snapshot_required", (event: MessageEvent<string>) => {
    markConnectionAlive();
    try {
      const parsed = JSON.parse(event.data) as { currentSeq?: unknown };
      if (typeof parsed.currentSeq === "number" && Number.isInteger(parsed.currentSeq)) {
        state.lastSeq = parsed.currentSeq;
      }
    } catch {
      state.lastSeq = 0;
    }
  });

  source.onerror = scheduleReconnect;
}

function tearDownSharedStream(state: SharedTaskCenterStream): void {
  clearStaleTimer(state);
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

/** 若任务中心 SSE 正处于断线重连退避中，立即触发重连。 */
export function ensureTaskCenterStreamConnected(): void {
  if (sharedStream === null || sharedStream.subscribers <= 0) return;
  if (sharedStream.source !== null) return;
  if (sharedStream.reconnectTimer !== null) {
    clearTimeout(sharedStream.reconnectTimer);
    sharedStream.reconnectTimer = null;
  }
  connectSharedStream(sharedStream);
}

/** 订阅全局轻量 Task Center SSE（模块内单连接引用计数），即时同步待执行队列、任务列表与调度 IM。 */
export function useTaskCenterEvents(
  enabled: boolean,
  onSessionListChanged: () => Promise<void>,
): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    if (sharedStream === null) {
      sharedStream = {
        closeTimer: null,
        lastSeq: null,
        onSessionListChanged,
        queryClient,
        reconnectTimer: null,
        source: null,
        staleTimer: null,
        subscribers: 0,
      };
    }
    const state = sharedStream;
    state.onSessionListChanged = onSessionListChanged;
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
  }, [enabled, onSessionListChanged, queryClient]);
}
