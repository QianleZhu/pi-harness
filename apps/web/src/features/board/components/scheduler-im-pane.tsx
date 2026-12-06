"use client";

import {
  ChatMessage as ChatMessagePrimitive,
  TextShimmer,
} from "@agile-avocation/ui-pro";
import { EmptyState } from "@agile-avocation/ui-pro/empty-state";
import { ArrowShapeTurnUpLeft, ArrowUp, At, Xmark } from "@gravity-ui/icons";
import {
  Avatar,
  Button,
  Chip,
  Popover,
  ScrollShadow,
  Spinner,
  TextArea,
  Tooltip,
  toast,
} from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AssistantMarkdown } from "../../../components/ai/assistant-markdown";
import type { BoardTask } from "../api/board-task-api";
import type { SchedulerMessage } from "../api/scheduler-api";
import {
  BOARD_TASK_STATUS_LABELS,
  SchedulerMessageRole,
} from "../constants/board-task";
import {
  formatClockTime,
  formatDateDivider,
  getBoardTaskStatusColor,
} from "../utils/board-format";
import { SchedulerImCard } from "./scheduler-im-card";

export interface SchedulerImPaneProps {
  assistantName: string;
  hasMoreMessages: boolean;
  isFetchingMore: boolean;
  isLoading: boolean;
  isSending: boolean;
  isTyping: boolean;
  messages: readonly SchedulerMessage[];
  onConfirmTask: (taskId: string) => Promise<void>;
  onDismissCard: (messageId: string) => Promise<void>;
  onLoadMore: () => void;
  onOpenTask: (taskId: string) => void;
  onReopenTask: (taskId: string, prompt: string) => Promise<void>;
  onResumeQueue: () => Promise<void>;
  onRetryTask: (taskId: string) => Promise<void>;
  onSendMessage: (input: {
    mentionedTaskIds: readonly string[];
    replyToMessageId: string | null;
    text: string;
  }) => Promise<void>;
  tasks: readonly BoardTask[];
}

export function SchedulerImPane({
  assistantName,
  hasMoreMessages,
  isFetchingMore,
  isLoading,
  isSending,
  isTyping,
  messages,
  onConfirmTask,
  onDismissCard,
  onLoadMore,
  onOpenTask,
  onReopenTask,
  onResumeQueue,
  onRetryTask,
  onSendMessage,
  tasks,
}: SchedulerImPaneProps) {
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<SchedulerMessage | null>(null);
  const [mentionedTaskIds, setMentionedTaskIds] = useState<string[]>([]);
  const [isMentionOpen, setIsMentionOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  const shouldStickBottomRef = useRef(true);
  const prevLastSeqRef = useRef<number | null>(null);

  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const taskById = useMemo(
    () => new Map(tasks.map((task) => [task.id, task])),
    [tasks],
  );
  const activeTasks = useMemo(
    () => tasks.filter((task) => task.archivedAt === null),
    [tasks],
  );

  const lastSeq = messages.at(-1)?.seq ?? null;

  useEffect(() => {
    if (lastSeq === null) return;
    const isInitialLoad = prevLastSeqRef.current === null;
    const hasNewTail =
      prevLastSeqRef.current !== null && lastSeq > prevLastSeqRef.current;
    prevLastSeqRef.current = lastSeq;
    if (isInitialLoad || (hasNewTail && shouldStickBottomRef.current)) {
      requestAnimationFrame(() => {
        bottomSentinelRef.current?.scrollIntoView({
          behavior: isInitialLoad ? "auto" : "smooth",
        });
      });
    }
  }, [lastSeq]);

  useEffect(() => {
    if (isTyping && shouldStickBottomRef.current) {
      requestAnimationFrame(() => {
        bottomSentinelRef.current?.scrollIntoView({ behavior: "smooth" });
      });
    }
  }, [isTyping]);

  const handleScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const distanceFromBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight;
    shouldStickBottomRef.current = distanceFromBottom < 120;
  };

  const toggleMentionTask = (taskId: string) => {
    setMentionedTaskIds((current) =>
      current.includes(taskId)
        ? current.filter((id) => id !== taskId)
        : [...current, taskId],
    );
  };

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed || isSending) return;
    const currentReplyId = replyTo?.id ?? null;
    const currentMentions = [...mentionedTaskIds];
    setDraft("");
    setReplyTo(null);
    setMentionedTaskIds([]);
    shouldStickBottomRef.current = true;
    void onSendMessage({
      mentionedTaskIds: currentMentions,
      replyToMessageId: currentReplyId,
      text: trimmed,
    }).catch((error: unknown) => {
      setDraft(trimmed);
      setMentionedTaskIds(currentMentions);
      toast.danger(error instanceof Error ? error.message : "发送消息失败");
    });
  };

  return (
    <section
      aria-label="调度对话"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <ScrollShadow
        className="min-h-0 flex-1 overscroll-y-contain"
        orientation="vertical"
        ref={scrollRef}
        onScroll={handleScroll}
      >
        <div
          className={`mx-auto flex w-full max-w-[760px] flex-col gap-3 px-4 py-4 ${
            !isLoading && messages.length === 0
              ? "min-h-full justify-center"
              : ""
          }`}
        >
          {hasMoreMessages ? (
            <div className="flex justify-center">
              <Button
                isPending={isFetchingMore}
                size="sm"
                variant="tertiary"
                onPress={onLoadMore}
              >
                加载更早消息
              </Button>
            </div>
          ) : null}

          {isLoading ? (
            <div className="flex min-h-full flex-1 items-center justify-center">
              <Spinner />
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-8">
              <EmptyState size="sm">
                <EmptyState.Media>
                  <Avatar className="size-12" size="lg">
                    <Avatar.Image
                      alt="PI Harness"
                      src="/images/pi-harness-logo.png"
                    />
                    <Avatar.Fallback>PI</Avatar.Fallback>
                  </Avatar>
                </EmptyState.Media>
                <EmptyState.Header>
                  <EmptyState.Title>开始与{assistantName}对话</EmptyState.Title>
                </EmptyState.Header>
              </EmptyState>
            </div>
          ) : (
            messages.map((message, index) => {
              const previous = index > 0 ? messages[index - 1] : null;
              const showDateDivider =
                !previous || previous.localDate !== message.localDate;
              const quotedMessage = message.replyToMessageId
                ? messageById.get(message.replyToMessageId)
                : null;
              const isSystemCardOnly =
                message.role === SchedulerMessageRole.SYSTEM &&
                message.cardKind !== null;

              return (
                <div className="flex flex-col gap-2" key={message.id}>
                  {showDateDivider ? (
                    <div className="my-2 flex items-center gap-3">
                      <span className="h-px flex-1 bg-separator/70" />
                      <span className="text-[11px] text-muted tabular-nums">
                        {formatDateDivider(message.localDate)}
                      </span>
                      <span className="h-px flex-1 bg-separator/70" />
                    </div>
                  ) : null}

                  {message.role === SchedulerMessageRole.USER ? (
                    <div className="group flex flex-col items-end gap-1">
                      <ChatMessagePrimitive.User>
                        <ChatMessagePrimitive.Bubble className="max-w-[min(84%,34rem)]">
                          <ChatMessagePrimitive.Content className="flex flex-col gap-1.5">
                            {quotedMessage ? (
                              <div className="rounded-lg bg-surface/60 px-2.5 py-1 text-xs text-muted">
                                <span className="line-clamp-2">
                                  {quotedMessage.text}
                                </span>
                              </div>
                            ) : null}
                            {message.mentionedTaskIds.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {message.mentionedTaskIds.map((taskId) => {
                                  const task = taskById.get(taskId);
                                  return (
                                    <Chip
                                      className="h-5 min-h-5 cursor-[var(--cursor-interactive)] px-1.5 text-[11px]"
                                      key={taskId}
                                      size="sm"
                                      variant="soft"
                                      onClick={() => onOpenTask(taskId)}
                                    >
                                      @{task?.title ?? taskId.slice(0, 8)}
                                    </Chip>
                                  );
                                })}
                              </div>
                            ) : null}
                            <p className="text-sm leading-6 break-words whitespace-pre-wrap">
                              {message.text}
                            </p>
                          </ChatMessagePrimitive.Content>
                        </ChatMessagePrimitive.Bubble>
                      </ChatMessagePrimitive.User>
                      <div className="flex items-center gap-1 pr-1 text-[11px] text-muted opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <span className="tabular-nums">
                          {formatClockTime(message.createdAt)}
                        </span>
                        <Tooltip delay={0}>
                          <Button
                            isIconOnly
                            aria-label="引用此消息回复"
                            className="size-6 min-w-6"
                            size="sm"
                            variant="ghost"
                            onPress={() => setReplyTo(message)}
                          >
                            <ArrowShapeTurnUpLeft
                              aria-hidden
                              className="size-3.5"
                            />
                          </Button>
                          <Tooltip.Content>引用回复</Tooltip.Content>
                        </Tooltip>
                      </div>
                    </div>
                  ) : isSystemCardOnly ? (
                    <div className="flex flex-col gap-1">
                      <SchedulerImCard
                        message={message}
                        onConfirmTask={onConfirmTask}
                        onDismissCard={onDismissCard}
                        onOpenTask={onOpenTask}
                        onReopenTask={onReopenTask}
                        onResumeQueue={onResumeQueue}
                        onRetryTask={onRetryTask}
                      />
                      <span className="pl-1 text-[11px] text-muted tabular-nums">
                        {formatClockTime(message.createdAt)}
                      </span>
                    </div>
                  ) : (
                    <div className="group flex flex-col gap-1.5">
                      <ChatMessagePrimitive.Assistant>
                        <ChatMessagePrimitive.Body className="w-full max-w-full">
                          <ChatMessagePrimitive.Content className="flex flex-col gap-2">
                            {quotedMessage ? (
                              <div className="border-l-2 border-separator pl-2.5 text-xs text-muted">
                                <span className="line-clamp-2">
                                  {quotedMessage.text}
                                </span>
                              </div>
                            ) : null}
                            {message.text.trim().length > 0 ? (
                              <AssistantMarkdown>
                                {message.text}
                              </AssistantMarkdown>
                            ) : null}
                            {message.cardKind ? (
                              <SchedulerImCard
                                message={message}
                                onConfirmTask={onConfirmTask}
                                onDismissCard={onDismissCard}
                                onOpenTask={onOpenTask}
                                onReopenTask={onReopenTask}
                                onResumeQueue={onResumeQueue}
                                onRetryTask={onRetryTask}
                              />
                            ) : null}
                          </ChatMessagePrimitive.Content>
                        </ChatMessagePrimitive.Body>
                      </ChatMessagePrimitive.Assistant>
                      <div className="flex items-center gap-1 pl-1 text-[11px] text-muted opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <span className="tabular-nums">
                          {formatClockTime(message.createdAt)}
                        </span>
                        <Tooltip delay={0}>
                          <Button
                            isIconOnly
                            aria-label="引用此消息回复"
                            className="size-6 min-w-6"
                            size="sm"
                            variant="ghost"
                            onPress={() => setReplyTo(message)}
                          >
                            <ArrowShapeTurnUpLeft
                              aria-hidden
                              className="size-3.5"
                            />
                          </Button>
                          <Tooltip.Content>引用回复</Tooltip.Content>
                        </Tooltip>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {isTyping ? (
            <div className="py-1 pl-1">
              <TextShimmer className="text-sm">
                {assistantName}正在处理…
              </TextShimmer>
            </div>
          ) : null}
          <div ref={bottomSentinelRef} />
        </div>
      </ScrollShadow>

      <div className="shrink-0 bg-background px-4 pt-2 pb-3">
        <div className="mx-auto w-full max-w-[760px]">
          <div className="flex flex-col gap-2 rounded-3xl bg-field p-3 shadow-field">
            {replyTo ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-surface px-3 py-1.5 text-xs text-muted">
                <span className="line-clamp-1 min-w-0 flex-1">
                  引用：{replyTo.text}
                </span>
                <Button
                  isIconOnly
                  aria-label="取消引用"
                  className="size-6 min-w-6 shrink-0"
                  size="sm"
                  variant="ghost"
                  onPress={() => setReplyTo(null)}
                >
                  <Xmark aria-hidden className="size-3.5" />
                </Button>
              </div>
            ) : null}

            {mentionedTaskIds.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 px-1">
                {mentionedTaskIds.map((taskId) => {
                  const task = taskById.get(taskId);
                  return (
                    <Chip
                      className="h-6 min-h-6 gap-1 px-2 text-xs"
                      color="accent"
                      key={taskId}
                      size="sm"
                      variant="soft"
                    >
                      <span className="max-w-44 truncate">
                        @{task?.title ?? taskId.slice(0, 8)}
                      </span>
                      <Button
                        isIconOnly
                        aria-label={`移除提及 ${task?.title ?? taskId}`}
                        className="size-4 min-w-4 p-0"
                        size="sm"
                        variant="ghost"
                        onPress={() => toggleMentionTask(taskId)}
                      >
                        <Xmark aria-hidden className="size-3" />
                      </Button>
                    </Chip>
                  );
                })}
              </div>
            ) : null}

            <TextArea
              aria-label="给调度助理发送消息"
              className="max-h-40 min-h-[44px] w-full resize-none border-0 bg-transparent px-1 py-1 text-sm shadow-none"
              placeholder="输入需求、追问进度或安排新任务（Enter 发送，Shift+Enter 换行）…"
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  handleSubmit();
                }
              }}
            />

            <div className="flex items-center justify-between gap-2">
              <Popover isOpen={isMentionOpen} onOpenChange={setIsMentionOpen}>
                <Button size="sm" variant="ghost">
                  <At aria-hidden className="size-4" />
                  关联任务
                </Button>
                <Popover.Content
                  className="w-72 max-w-[calc(100vw-2rem)]"
                  placement="top start"
                >
                  <Popover.Dialog className="p-2">
                    <Popover.Heading className="px-2 py-1 text-xs font-medium text-muted">
                      选择要提及的任务
                    </Popover.Heading>
                    {activeTasks.length === 0 ? (
                      <p className="px-2 py-3 text-xs text-muted">
                        暂无进行中任务
                      </p>
                    ) : (
                      <ScrollShadow className="max-h-56" orientation="vertical">
                        <ul className="flex flex-col gap-0.5">
                          {activeTasks.map((task) => {
                            const isSelected = mentionedTaskIds.includes(
                              task.id,
                            );
                            return (
                              <li key={task.id}>
                                <Button
                                  className={`h-auto w-full justify-between gap-2 px-2 py-1.5 text-left ${
                                    isSelected ? "bg-accent-soft/60" : ""
                                  }`}
                                  size="sm"
                                  variant="ghost"
                                  onPress={() => {
                                    toggleMentionTask(task.id);
                                    setIsMentionOpen(false);
                                  }}
                                >
                                  <span className="truncate text-xs">
                                    {task.title}
                                  </span>
                                  <Chip
                                    className="h-4 min-h-4 shrink-0 px-1 text-[10px]"
                                    color={getBoardTaskStatusColor(task.status)}
                                    size="sm"
                                    variant="soft"
                                  >
                                    {BOARD_TASK_STATUS_LABELS[task.status]}
                                  </Chip>
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      </ScrollShadow>
                    )}
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>

              <Button
                isIconOnly
                aria-label="发送消息"
                className="size-8 min-w-8 rounded-full"
                isDisabled={!draft.trim()}
                isPending={isSending}
                size="sm"
                variant="primary"
                onPress={handleSubmit}
              >
                <ArrowUp aria-hidden className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
