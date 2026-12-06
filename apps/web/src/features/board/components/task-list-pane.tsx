"use client";

import { EmptyState } from "@agile-avocation/ui-pro/empty-state";
import { CircleExclamation, Folder, FolderFlows, Play } from "@gravity-ui/icons";
import { Alert, Button, Chip, ScrollShadow, SearchField, Spinner, Switch } from "@heroui/react";
import { useMemo } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import type { BoardTask } from "../api/board-task-api";
import type { SlotSnapshot } from "../api/dispatch-queue-api";
import {
  BOARD_TASK_STATUS_LABELS,
  BoardTaskStatus,
  isTaskNeedsAttention,
  TaskListFilter,
} from "../constants/board-task";
import { formatRelativeTimestamp, getBoardTaskStatusColor } from "../utils/board-format";

const FILTER_ITEMS: readonly { id: TaskListFilter; label: string }[] = [
  { id: TaskListFilter.ALL, label: "全部" },
  { id: TaskListFilter.ATTENTION, label: "待处理" },
  { id: TaskListFilter.ACTIVE, label: "进行中" },
];

export interface TaskListPaneProps {
  errorMessage?: string | null;
  filter: TaskListFilter;
  includeArchived: boolean;
  isLoading: boolean;
  isResumingQueue: boolean;
  onFilterChange: (filter: TaskListFilter) => void;
  onIncludeArchivedChange: (includeArchived: boolean) => void;
  onResumeQueue: () => void;
  onRetryLoad: () => void;
  onSearchQueryChange: (query: string) => void;
  onSelectTask: (taskId: string) => void;
  searchQuery: string;
  selectedTaskId: string | null;
  slots: SlotSnapshot | null;
  tasks: readonly BoardTask[];
}

export function TaskListPane({
  errorMessage,
  filter,
  includeArchived,
  isLoading,
  isResumingQueue,
  onFilterChange,
  onIncludeArchivedChange,
  onResumeQueue,
  onRetryLoad,
  onSearchQueryChange,
  onSelectTask,
  searchQuery,
  selectedTaskId,
  slots,
  tasks,
}: TaskListPaneProps) {
  const attentionCount = useMemo(() => tasks.filter(isTaskNeedsAttention).length, [tasks]);

  const filteredTasks = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    return tasks.filter((task) => {
      if (!includeArchived && task.archivedAt !== null) return false;
      if (filter === TaskListFilter.ATTENTION && !isTaskNeedsAttention(task)) return false;
      if (
        filter === TaskListFilter.ACTIVE &&
        task.status !== BoardTaskStatus.IN_PROGRESS &&
        task.status !== BoardTaskStatus.QUEUED &&
        task.status !== BoardTaskStatus.PENDING
      ) {
        return false;
      }
      if (keyword.length > 0) {
        const haystack = [
          task.title,
          task.objective,
          task.summary,
          task.workspaceName,
          task.attentionReason ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }, [filter, includeArchived, searchQuery, tasks]);

  return (
    <aside
      aria-label="任务列表"
      className="flex h-full min-h-0 flex-col border-b border-separator/70 bg-background md:border-r md:border-b-0"
    >
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-separator/70 p-3">
        <SearchField
          aria-label="搜索任务"
          value={searchQuery}
          variant="secondary"
          onChange={onSearchQueryChange}
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="搜索任务名称、目标或工作区" />
            <SearchField.ClearButton aria-label="清除搜索" />
          </SearchField.Group>
        </SearchField>

        <div className="flex items-center justify-between gap-2">
          <ToggleButtonGroup
            aria-label="按状态筛选任务"
            className="flex items-center gap-1"
            disallowEmptySelection
            selectedKeys={[filter]}
            selectionMode="single"
            onSelectionChange={(keys) => {
              const [first] = keys;
              const matched = FILTER_ITEMS.find((item) => item.id === first);
              if (matched) onFilterChange(matched.id);
            }}
          >
            {FILTER_ITEMS.map((item) => (
              <ToggleButton
                className="flex h-7 cursor-[var(--cursor-interactive)] items-center gap-1 rounded-lg px-2.5 text-xs text-muted outline-none hover:bg-default data-[focus-visible]:bg-default data-[selected]:bg-accent-soft data-[selected]:font-medium data-[selected]:text-accent-soft-foreground"
                id={item.id}
                key={item.id}
              >
                <span>{item.label}</span>
                {item.id === TaskListFilter.ATTENTION && attentionCount > 0 ? (
                  <span className="tabular-nums opacity-80">{attentionCount}</span>
                ) : null}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>

          <Switch
            aria-label="显示已归档任务"
            isSelected={includeArchived}
            size="sm"
            onChange={onIncludeArchivedChange}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
            <span className="text-xs text-muted">归档</span>
          </Switch>
        </div>

        {slots?.queuePaused ? (
          <Alert status="warning">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title className="text-xs">队列已暂停</Alert.Title>
              <Alert.Description className="text-xs">
                检测到 {slots.pausedRestartCount || slots.pausedCount} 条重启前待执行消息。
              </Alert.Description>
              <div className="mt-1.5">
                <Button
                  isPending={isResumingQueue}
                  size="sm"
                  variant="secondary"
                  onPress={onResumeQueue}
                >
                  <Play aria-hidden className="size-3.5" />
                  全部恢复
                </Button>
              </div>
            </Alert.Content>
          </Alert>
        ) : null}
      </div>

      <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
        {isLoading ? (
          <div className="flex h-40 items-center justify-center">
            <Spinner />
          </div>
        ) : errorMessage ? (
          <div className="p-4">
            <EmptyState size="sm">
              <EmptyState.Media variant="icon">
                <CircleExclamation aria-hidden className="text-danger" />
              </EmptyState.Media>
              <EmptyState.Header>
                <EmptyState.Title>任务加载失败</EmptyState.Title>
                <EmptyState.Description>{errorMessage}</EmptyState.Description>
              </EmptyState.Header>
              <EmptyState.Content>
                <Button size="sm" variant="secondary" onPress={onRetryLoad}>
                  重试
                </Button>
              </EmptyState.Content>
            </EmptyState>
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="p-6">
            <EmptyState size="sm">
              <EmptyState.Media variant="icon">
                <FolderFlows aria-hidden className="text-muted" />
              </EmptyState.Media>
              <EmptyState.Header>
                <EmptyState.Title>
                  {searchQuery.trim() ? "没有匹配的任务" : "暂无任务"}
                </EmptyState.Title>
                <EmptyState.Description>
                  {searchQuery.trim()
                    ? "尝试调整关键词或切换筛选状态。"
                    : "直接在右侧调度对话中描述需求，调度助理会自动拆解并创建任务。"}
                </EmptyState.Description>
              </EmptyState.Header>
            </EmptyState>
          </div>
        ) : (
          <ul className="flex flex-col gap-1 p-2">
            {filteredTasks.map((task) => {
              const isSelected = task.id === selectedTaskId;
              const statusColor = getBoardTaskStatusColor(task.status);
              const previewText =
                task.attentionReason ?? task.summary ?? task.currentStep ?? task.objective;

              return (
                <li className="relative rounded-xl" key={task.id}>
                  <Button
                    {...(isSelected ? { "aria-current": "page" as const } : {})}
                    aria-label={`查看任务：${task.title}`}
                    className={`h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-xl px-3 py-2.5 text-left whitespace-normal ${
                      isSelected ? "bg-accent-soft/50 text-foreground" : "bg-transparent"
                    }`}
                    variant="ghost"
                    onPress={() => onSelectTask(task.id)}
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <span
                        className={`line-clamp-1 min-w-0 flex-1 text-sm font-medium ${
                          task.status === BoardTaskStatus.COMPLETED
                            ? "text-muted line-through"
                            : "text-foreground"
                        }`}
                      >
                        {task.title}
                      </span>
                      <Chip
                        className="h-5 min-h-5 shrink-0 px-1.5 text-[11px]"
                        color={statusColor}
                        size="sm"
                        variant="soft"
                      >
                        {BOARD_TASK_STATUS_LABELS[task.status]}
                      </Chip>
                    </div>

                    {previewText ? (
                      <p className="line-clamp-2 w-full text-xs leading-5 text-muted">
                        {previewText}
                      </p>
                    ) : null}

                    <div className="flex w-full items-center justify-between gap-2 text-[11px] text-muted">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Folder aria-hidden className="size-3 shrink-0" />
                        <span className="truncate">{task.workspaceName}</span>
                        {task.sessions.length > 0 ? (
                          <span className="shrink-0 tabular-nums">
                            · {task.sessions.length} 会话
                          </span>
                        ) : null}
                        {task.archivedAt !== null ? (
                          <span className="shrink-0 text-muted">· 已归档</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatRelativeTimestamp(task.updatedAt)}
                      </span>
                    </div>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </ScrollShadow>
    </aside>
  );
}
