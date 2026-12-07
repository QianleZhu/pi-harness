"use client";

import { EmptyState } from "@agile-avocation/ui-pro/empty-state";
import {
  ArrowLeft,
  ArrowUpRightFromSquare,
  Check,
  CircleExclamation,
  Folder,
  Play,
} from "@gravity-ui/icons";
import { Alert, Button, Card, Chip, ScrollShadow, Spinner } from "@heroui/react";
import type { BoardTask, BoardTaskDetail } from "../api/board-task-api";
import {
  BoardTaskStatus,
  TASK_SESSION_STATUS_LABELS,
} from "../constants/board-task";
import { formatRelativeTimestamp, getTaskSessionStatusColor } from "../utils/board-format";
import { BoardTaskStatusChip } from "./board-task-status-chip";

export interface TaskDetailPaneProps {
  errorMessage?: string | null;
  isCompleting: boolean;
  isLoading: boolean;
  isResuming?: boolean;
  onBack: () => void;
  onComplete: () => void;
  onOpenSession: (sessionId: string) => void;
  onResume?: () => void;
  onRetryLoad: () => void;
  task: BoardTaskDetail | BoardTask | null;
}

/** 展示实时任务状态与每个关联会话的最近一轮执行进度。 */
export function TaskDetailPane({
  errorMessage,
  isCompleting,
  isLoading,
  isResuming = false,
  onBack,
  onComplete,
  onOpenSession,
  onResume,
  onRetryLoad,
  task,
}: TaskDetailPaneProps) {
  if (isLoading && !task) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (errorMessage && !task) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState size="sm">
          <EmptyState.Media variant="icon">
            <CircleExclamation aria-hidden className="text-danger" />
          </EmptyState.Media>
          <EmptyState.Header>
            <EmptyState.Title>无法加载任务详情</EmptyState.Title>
            <EmptyState.Description>{errorMessage}</EmptyState.Description>
          </EmptyState.Header>
          <EmptyState.Content>
            <div className="flex gap-2">
              <Button size="sm" variant="tertiary" onPress={onBack}>
                返回调度
              </Button>
              <Button size="sm" variant="primary" onPress={onRetryLoad}>
                重试
              </Button>
            </div>
          </EmptyState.Content>
        </EmptyState>
      </div>
    );
  }

  if (!task) return null;

  const canComplete = task.status === BoardTaskStatus.CONFIRMATION;
  const hasUserPausedSession = task.sessions.some((session) => session.isUserPaused);
  const canResume =
    task.status !== BoardTaskStatus.COMPLETED && hasUserPausedSession && onResume !== undefined;

  return (
    <section
      aria-label={`任务详情：${task.title}`}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator/70 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="sm" variant="ghost" onPress={onBack}>
            <ArrowLeft aria-hidden className="size-4" />
            返回调度
          </Button>
          <h2 className="truncate text-sm font-semibold text-foreground">{task.title}</h2>
          <BoardTaskStatusChip className="h-5 min-h-5 shrink-0 px-1.5 text-[11px]" task={task} />
        </div>

        {canComplete || canResume ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {canResume ? (
              <Button
                isDisabled={isCompleting}
                isPending={isResuming}
                size="sm"
                variant="secondary"
                onPress={onResume}
              >
                <Play aria-hidden className="size-3.5" />
                继续调度
              </Button>
            ) : null}
            {canComplete ? (
              <Button
                isDisabled={isResuming}
                isPending={isCompleting}
                size="sm"
                variant="primary"
                onPress={onComplete}
              >
                <Check aria-hidden className="size-3.5" />
                确认完成
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>

      <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 py-5">
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted">任务目标</h3>
            <Card className="rounded-2xl border border-separator/70 bg-surface p-4 shadow-none">
              <p className="text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
                {task.objective || "暂无详细目标描述"}
              </p>
            </Card>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted">最新进展</h3>
              <span className="text-xs text-muted tabular-nums">
                更新于 {formatRelativeTimestamp(task.summaryUpdatedAt ?? task.updatedAt)}
              </span>
            </div>
            {task.attentionReason ? (
              <Alert status="warning">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Title>当前需要关注</Alert.Title>
                  <Alert.Description>{task.attentionReason}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : null}
            <Card className="rounded-2xl border border-separator/70 bg-surface p-4 shadow-none">
              <p className="text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
                {task.summary || task.currentStep || "等待执行或汇总最新进展…"}
              </p>
            </Card>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted">关联会话（{task.sessions.length}）</h3>
            </div>
            {task.sessions.length === 0 ? (
              <Card className="rounded-2xl border border-separator/70 bg-surface p-4 shadow-none">
                <p className="text-sm text-muted">暂未创建或绑定执行会话。</p>
              </Card>
            ) : (
              <ul className="flex flex-col gap-2">
                {task.sessions.map((session) => (
                  <li key={session.sessionId}>
                    <Card className="gap-2 rounded-2xl border border-separator/70 bg-surface p-3.5 shadow-none">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {session.title}
                            </span>
                            {session.roleLabel ? (
                              <Chip
                                className="h-5 min-h-5 px-1.5 text-[11px]"
                                size="sm"
                                variant="soft"
                              >
                                {session.roleLabel}
                              </Chip>
                            ) : null}
                            <Chip
                              className="h-5 min-h-5 px-1.5 text-[11px]"
                              color={getTaskSessionStatusColor(session.executionStatus)}
                              size="sm"
                              variant="soft"
                            >
                              {session.pendingApprovalCount > 0
                                ? "等待审批"
                                : TASK_SESSION_STATUS_LABELS[session.executionStatus]}
                            </Chip>
                            {session.isUserPaused ? (
                              <Chip
                                className="h-5 min-h-5 px-1.5 text-[11px]"
                                color="warning"
                                size="sm"
                                variant="soft"
                              >
                                手动接管中
                              </Chip>
                            ) : null}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                            <Folder aria-hidden className="size-3.5 shrink-0" />
                            <span className="truncate">{session.workspaceName}</span>
                          </div>
                        </div>
                        <Button
                          className="shrink-0"
                          size="sm"
                          variant="secondary"
                          onPress={() => onOpenSession(session.sessionId)}
                        >
                          打开会话
                          <ArrowUpRightFromSquare aria-hidden className="size-3.5" />
                        </Button>
                      </div>
                      {session.currentStep || session.progress ? (
                        <p className="text-xs leading-5 text-muted tabular-nums">
                          {session.currentStep}
                          {session.currentStep && session.progress ? " · " : null}
                          {session.progress
                            ? `已完成 ${session.progress.completed}/${session.progress.total} 步`
                            : null}
                        </p>
                      ) : null}
                      {session.summary ? (
                        <p className="line-clamp-3 text-xs leading-5 text-muted">
                          {session.summary}
                        </p>
                      ) : null}
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </ScrollShadow>
    </section>
  );
}
