"use client";

import { Chip, Tabs, toast } from "@heroui/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ChatNavbarActions } from "../../chat";
import { reopenBoardTask, retryBoardTask, updateBoardTask } from "../api/board-task-api";
import {
  boardTaskDetailQueryOptions,
  boardTaskListQueryOptions,
  boardTaskQueryKeys,
} from "../api/board-task-queries";
import { resumeAllDispatchQueue } from "../api/dispatch-queue-api";
import { dispatchQueueQueryKeys, dispatchQueueQueryOptions } from "../api/dispatch-queue-queries";
import { dismissSchedulerCard, sendSchedulerMessage } from "../api/scheduler-api";
import {
  schedulerMemoryOverviewQueryOptions,
  schedulerMessagesInfiniteQueryOptions,
  schedulerStateQueryOptions,
} from "../api/scheduler-queries";
import { upsertSchedulerMessageInCache } from "../api/use-task-center-events";
import { SchedulerImPane } from "../components/scheduler-im-pane";
import { SchedulerMemoryView } from "../components/scheduler-memory-view";
import { SchedulerTraceView } from "../components/scheduler-trace-view";
import { TaskDetailPane } from "../components/task-detail-pane";
import { TaskListPane } from "../components/task-list-pane";
import {
  type BoardRouteSearch,
  BoardTaskStatus,
  BoardViewMode,
  isBoardViewMode,
  TaskListFilter,
} from "../constants/board-task";
import { formatLocalDateToday } from "../utils/board-format";

export interface BoardPageProps {
  onSearchChange: (
    updater: Partial<BoardRouteSearch> | ((prev: BoardRouteSearch) => BoardRouteSearch),
    replace?: boolean,
  ) => void;
  search: BoardRouteSearch;
}

const MobileChatPane = {
  IM: "im",
  TASKS: "tasks",
} as const;
type MobileChatPane = (typeof MobileChatPane)[keyof typeof MobileChatPane];

export function BoardPage({ onSearchChange, search }: BoardPageProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [mobileChatPane, setMobileChatPane] = useState<MobileChatPane>(MobileChatPane.IM);

  const includeArchived = Boolean(search.archived);
  const taskFilter = search.status ?? TaskListFilter.ALL;
  const searchQueryText = search.q ?? "";
  const selectedTaskId = search.taskId ?? null;

  const tasksQuery = useQuery(boardTaskListQueryOptions(includeArchived));
  const detailQuery = useQuery({
    ...boardTaskDetailQueryOptions(selectedTaskId ?? ""),
    enabled: search.view === BoardViewMode.CHAT && selectedTaskId !== null,
  });
  const queueQuery = useQuery(dispatchQueueQueryOptions({}));
  const schedulerStateQuery = useQuery(schedulerStateQueryOptions());
  const messagesQuery = useInfiniteQuery(schedulerMessagesInfiniteQueryOptions());
  const memoryOverviewQuery = useQuery(schedulerMemoryOverviewQueryOptions());

  const tasks = tasksQuery.data ?? [];
  const slots = queueQuery.data?.slots ?? null;
  const assistantName = memoryOverviewQuery.data?.soul.name?.trim() || "调度助理";

  const selectedTaskSummary = useMemo(
    () => (selectedTaskId ? (tasks.find((task) => task.id === selectedTaskId) ?? null) : null),
    [selectedTaskId, tasks],
  );
  const selectedTask = detailQuery.data ?? selectedTaskSummary;

  const messages = useMemo(() => {
    const pages = messagesQuery.data?.pages ?? [];
    const byId = new Map<string, (typeof pages)[number]["messages"][number]>();
    for (const page of [...pages].reverse()) {
      for (const message of page.messages) {
        byId.set(message.id, message);
      }
    }
    return [...byId.values()].sort((left, right) => left.seq - right.seq);
  }, [messagesQuery.data?.pages]);

  const sendMessageMutation = useMutation({
    mutationFn: sendSchedulerMessage,
    onSuccess: (created) => {
      upsertSchedulerMessageInCache(queryClient, created);
    },
  });

  const dismissCardMutation = useMutation({
    mutationFn: dismissSchedulerCard,
    onSuccess: (updated) => {
      upsertSchedulerMessageInCache(queryClient, updated);
    },
  });

  const resumeQueueMutation = useMutation({
    mutationFn: resumeAllDispatchQueue,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: dispatchQueueQueryKeys.all });
      toast.success(
        result.resumedCount > 0 ? `已恢复 ${result.resumedCount} 条待执行消息` : "队列已恢复",
      );
    },
    onError: (error: unknown) => {
      toast.danger(error instanceof Error ? error.message : "恢复队列失败");
    },
  });

  const completeTaskMutation = useMutation({
    mutationFn: (taskId: string) => updateBoardTask(taskId, { status: BoardTaskStatus.COMPLETED }),
    onSuccess: (_, taskId) => {
      void queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
      void queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.detail(taskId) });
      toast.success("任务已确认完成");
    },
    onError: (error: unknown) => {
      toast.danger(error instanceof Error ? error.message : "确认完成失败");
    },
  });

  const toggleArchiveMutation = useMutation({
    mutationFn: ({ archived, taskId }: { archived: boolean; taskId: string }) =>
      updateBoardTask(taskId, { archived }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
      if (updated.archivedAt !== null && !includeArchived && selectedTaskId === updated.id) {
        onSearchChange((prev) => {
          const { taskId: _removed, ...rest } = prev;
          return rest;
        });
      }
      toast.success(updated.archivedAt !== null ? "任务已归档" : "任务已取消归档");
    },
    onError: (error: unknown) => {
      toast.danger(error instanceof Error ? error.message : "更新归档状态失败");
    },
  });

  const reopenTaskMutation = useMutation({
    mutationFn: ({ prompt, taskId }: { prompt: string; taskId: string }) =>
      reopenBoardTask(taskId, { prompt }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
      toast.success("已提交打回修改");
    },
  });

  const retryTaskMutation = useMutation({
    mutationFn: (taskId: string) => retryBoardTask(taskId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardTaskQueryKeys.all });
      toast.success("已重新派发任务");
    },
  });

  const handleOpenTask = (taskId: string) => {
    onSearchChange(
      (prev) => ({
        ...prev,
        taskId,
        view: BoardViewMode.CHAT,
      }),
      false,
    );
  };

  const handleCloseTask = () => {
    onSearchChange((prev) => {
      const { taskId: _removed, ...rest } = prev;
      return rest;
    }, false);
  };

  return (
    <>
      <ChatNavbarActions>
        {slots ? (
          <Chip
            className="hidden h-7 px-2.5 text-xs tabular-nums sm:inline-flex"
            color={slots.queuePaused ? "warning" : "default"}
            size="sm"
            variant="soft"
          >
            {slots.activeTaskUsed}/{slots.maxConcurrentTasks} 活跃任务
            {slots.queuedCount > 0 ? ` · ${slots.queuedCount} 排队` : ""}
            {slots.queuePaused ? " · 已暂停" : ""}
          </Chip>
        ) : null}

        <Tabs
          key={search.view}
          selectedKey={search.view}
          variant="primary"
          onSelectionChange={(key) => {
            if (!isBoardViewMode(key)) return;
            onSearchChange((prev) => ({ ...prev, view: key }), false);
          }}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label="切换任务中心视图" className="p-0.5">
              <Tabs.Tab className="h-7 px-2.5 text-xs" id={BoardViewMode.CHAT}>
                调度
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab className="h-7 px-2.5 text-xs" id={BoardViewMode.TRACE}>
                Trace
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab className="h-7 px-2.5 text-xs" id={BoardViewMode.MEMORY}>
                记忆
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      </ChatNavbarActions>

      <div className="flex h-[calc(100svh-var(--chat-navbar-height,64px))] min-h-0 flex-col overflow-hidden bg-background">
        {search.view === BoardViewMode.CHAT ? (
          <>
            {selectedTaskId === null ? (
              <div className="flex shrink-0 items-center justify-between border-b border-separator/70 px-3 py-2 md:hidden">
                <Tabs
                  key={mobileChatPane}
                  selectedKey={mobileChatPane}
                  variant="primary"
                  onSelectionChange={(key) => {
                    if (key === MobileChatPane.IM || key === MobileChatPane.TASKS) {
                      setMobileChatPane(key);
                    }
                  }}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label="切换移动端任务中心面板" className="p-0.5">
                      <Tabs.Tab className="h-7 px-3 text-xs" id={MobileChatPane.IM}>
                        调度对话
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab className="h-7 px-3 text-xs" id={MobileChatPane.TASKS}>
                        任务列表（{tasks.length}）
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
              </div>
            ) : null}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                className={`h-full min-h-0 w-full md:block md:w-[310px] md:shrink-0 lg:w-[340px] ${
                  selectedTaskId === null && mobileChatPane === MobileChatPane.TASKS
                    ? "block"
                    : "hidden"
                }`}
              >
                <TaskListPane
                  errorMessage={tasksQuery.isError ? tasksQuery.error.message : null}
                  filter={taskFilter}
                  includeArchived={includeArchived}
                  isLoading={tasksQuery.isPending}
                  isResumingQueue={resumeQueueMutation.isPending}
                  searchQuery={searchQueryText}
                  selectedTaskId={selectedTaskId}
                  slots={slots}
                  tasks={tasks}
                  onFilterChange={(nextFilter) =>
                    onSearchChange((prev) => {
                      const next = { ...prev };
                      if (nextFilter === TaskListFilter.ALL) {
                        delete next.status;
                      } else {
                        next.status = nextFilter;
                      }
                      return next;
                    })
                  }
                  onIncludeArchivedChange={(nextArchived) =>
                    onSearchChange((prev) => {
                      const next = { ...prev };
                      if (nextArchived) {
                        next.archived = true;
                      } else {
                        delete next.archived;
                      }
                      return next;
                    })
                  }
                  onResumeQueue={() => resumeQueueMutation.mutate()}
                  onRetryLoad={() => void tasksQuery.refetch()}
                  onSearchQueryChange={(nextQuery) =>
                    onSearchChange((prev) => {
                      const next = { ...prev };
                      if (nextQuery.trim().length === 0) {
                        delete next.q;
                      } else {
                        next.q = nextQuery;
                      }
                      return next;
                    })
                  }
                  onSelectTask={(taskId) => {
                    handleOpenTask(taskId);
                    setMobileChatPane(MobileChatPane.IM);
                  }}
                />
              </div>

              <div
                className={`h-full min-h-0 min-w-0 flex-1 md:block ${
                  selectedTaskId !== null || mobileChatPane === MobileChatPane.IM
                    ? "block"
                    : "hidden"
                }`}
              >
                {selectedTaskId !== null ? (
                  <TaskDetailPane
                    errorMessage={detailQuery.isError ? detailQuery.error.message : null}
                    isArchiving={toggleArchiveMutation.isPending}
                    isCompleting={completeTaskMutation.isPending}
                    isLoading={detailQuery.isPending}
                    task={selectedTask}
                    onBack={handleCloseTask}
                    onComplete={() => {
                      if (selectedTask) completeTaskMutation.mutate(selectedTask.id);
                    }}
                    onOpenSession={(sessionId) => {
                      void router.navigate({
                        params: { chatId: sessionId },
                        to: "/$chatId",
                      });
                    }}
                    onRetryLoad={() => void detailQuery.refetch()}
                    onToggleArchive={() => {
                      if (!selectedTask) return;
                      toggleArchiveMutation.mutate({
                        archived: selectedTask.archivedAt === null,
                        taskId: selectedTask.id,
                      });
                    }}
                  />
                ) : (
                  <SchedulerImPane
                    assistantName={assistantName}
                    hasMoreMessages={Boolean(messagesQuery.hasNextPage)}
                    isFetchingMore={messagesQuery.isFetchingNextPage}
                    isLoading={messagesQuery.isPending}
                    isSending={sendMessageMutation.isPending}
                    isTyping={schedulerStateQuery.data?.isTyping ?? false}
                    messages={messages}
                    tasks={tasks}
                    onConfirmTask={async (taskId) => {
                      await completeTaskMutation.mutateAsync(taskId);
                    }}
                    onDismissCard={async (messageId) => {
                      await dismissCardMutation.mutateAsync(messageId);
                    }}
                    onLoadMore={() => {
                      if (messagesQuery.hasNextPage && !messagesQuery.isFetchingNextPage) {
                        void messagesQuery.fetchNextPage();
                      }
                    }}
                    onOpenTask={handleOpenTask}
                    onOpenTodayTrace={() =>
                      onSearchChange(
                        (prev) => ({
                          ...prev,
                          date: formatLocalDateToday(),
                          view: BoardViewMode.TRACE,
                        }),
                        false,
                      )
                    }
                    onReopenTask={async (taskId, prompt) => {
                      await reopenTaskMutation.mutateAsync({ prompt, taskId });
                    }}
                    onResumeQueue={async () => {
                      await resumeQueueMutation.mutateAsync();
                    }}
                    onRetryTask={async (taskId) => {
                      await retryTaskMutation.mutateAsync(taskId);
                    }}
                    onSendMessage={async (input) => {
                      await sendMessageMutation.mutateAsync({
                        ...(input.mentionedTaskIds.length > 0
                          ? { mentionedTaskIds: input.mentionedTaskIds }
                          : {}),
                        ...(input.replyToMessageId === null
                          ? {}
                          : { replyToMessageId: input.replyToMessageId }),
                        text: input.text,
                      });
                    }}
                  />
                )}
              </div>
            </div>
          </>
        ) : search.view === BoardViewMode.TRACE ? (
          <SchedulerTraceView
            selectedDate={search.date}
            onDateChange={(nextDate) => onSearchChange((prev) => ({ ...prev, date: nextDate }))}
            onOpenTask={handleOpenTask}
          />
        ) : (
          <SchedulerMemoryView
            selectedSourceId={search.sourceId}
            onSelectSourceId={(nextSourceId) =>
              onSearchChange((prev) => {
                const next = { ...prev };
                if (nextSourceId) {
                  next.sourceId = nextSourceId;
                } else {
                  delete next.sourceId;
                }
                return next;
              })
            }
          />
        )}
      </div>
    </>
  );
}
