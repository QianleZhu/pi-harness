"use client";

import { ArrowRotateRight, Pencil, Play, TrashBin as Trash2 } from "@gravity-ui/icons";
import { Button, Chip, ScrollShadow, Surface, TextArea, Tooltip, toast } from "@heroui/react";
import { useCallback, useState } from "react";
import { cn } from "../../../shared/utils/cn";
import type { DispatchQueueItem } from "../api/dispatch-queue-api";
import {
  DISPATCH_SOURCE_LABELS,
  DispatchPauseReason,
  DispatchPriority,
  DispatchQueueStatus,
  formatDispatchPauseReason,
} from "../constants/dispatch-queue";

export interface DispatchQueueListProps {
  className?: string;
  isSessionRunning?: boolean;
  items: readonly DispatchQueueItem[];
  onCancel: (itemId: string) => Promise<void>;
  onResumeAll?: () => Promise<void>;
  onRunNow: (itemId: string) => Promise<void>;
  onUpdate: (itemId: string, prompt: string) => Promise<void>;
  pausedRestartCount?: number;
  queuePaused?: boolean;
  variant?: "composer" | "panel";
}

export function DispatchQueueList({
  className,
  isSessionRunning = false,
  items,
  onCancel,
  onResumeAll,
  onRunNow,
  onUpdate,
  pausedRestartCount = 0,
  queuePaused = false,
  variant = "panel",
}: DispatchQueueListProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [isResumingAll, setIsResumingAll] = useState(false);

  const setDraftTextAreaRef = useCallback((textArea: HTMLTextAreaElement | null) => {
    if (!textArea) return;
    textArea.focus({ preventScroll: true });
    textArea.setSelectionRange(textArea.value.length, textArea.value.length);
  }, []);

  if (items.length === 0) return null;

  const hasRestartPaused =
    queuePaused ||
    pausedRestartCount > 0 ||
    items.some(
      (item) =>
        item.status === DispatchQueueStatus.PAUSED &&
        item.pauseReason === DispatchPauseReason.DAEMON_RESTARTED,
    );
  const isBusy = pendingId !== null || isResumingAll;

  const handleSave = async (item: DispatchQueueItem) => {
    const prompt = draft.trim();
    if (!prompt || prompt === item.prompt) return;
    setPendingId(item.id);
    try {
      await onUpdate(item.id, prompt);
      setEditingId(null);
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "保存排队消息失败");
    } finally {
      setPendingId(null);
    }
  };

  const handleCancel = async (itemId: string) => {
    setPendingId(itemId);
    try {
      await onCancel(itemId);
      if (editingId === itemId) setEditingId(null);
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "取消排队消息失败");
    } finally {
      setPendingId(null);
    }
  };

  const handleRunNow = async (itemId: string) => {
    setPendingId(itemId);
    try {
      await onRunNow(itemId);
      if (editingId === itemId) setEditingId(null);
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "立即执行失败");
    } finally {
      setPendingId(null);
    }
  };

  const handleResumeAll = async () => {
    if (!onResumeAll) return;
    setIsResumingAll(true);
    try {
      await onResumeAll();
      toast.success("已恢复待执行队列自动调度");
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "恢复队列失败");
    } finally {
      setIsResumingAll(false);
    }
  };

  return (
    <Surface
      aria-label="待执行队列"
      className={cn(
        variant === "composer"
          ? "mb-2 rounded-2xl bg-default px-2.5 py-2"
          : "rounded-2xl bg-default px-3 py-2.5",
        className,
      )}
      role="region"
      variant="secondary"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 pb-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-xs font-medium text-foreground">待执行队列</h3>
          <span className="text-xs tabular-nums text-muted">{items.length} 条</span>
          {hasRestartPaused ? (
            <Chip color="warning" size="sm" variant="soft">
              重启已暂停
            </Chip>
          ) : null}
          {variant === "composer" && !isSessionRunning ? (
            <span className="text-xs text-muted">
              发送新消息时可选「跟在后面」或「直接发送」（原队列将在本轮结束后执行）
            </span>
          ) : null}
        </div>
        {hasRestartPaused && onResumeAll ? (
          <Button
            className="h-6 min-w-0 gap-1 px-2 text-xs"
            isDisabled={isBusy}
            isPending={isResumingAll}
            size="sm"
            variant="secondary"
            onPress={() => void handleResumeAll()}
          >
            <ArrowRotateRight aria-hidden className="size-3" />
            全部恢复
          </Button>
        ) : null}
      </div>

      <ScrollShadow
        className={cn(
          "space-y-1 overflow-y-auto",
          variant === "composer" ? "max-h-36" : "max-h-64",
        )}
        orientation="vertical"
      >
        {items.map((item, index) => {
          const isEditing = editingId === item.id;
          const isPending = pendingId === item.id;
          const isPaused = item.status === DispatchQueueStatus.PAUSED;
          const isForceNow = item.priority === DispatchPriority.FORCE_NOW;
          const contextCount = item.attachmentCount + item.referenceCount;
          const pauseHint = isPaused ? formatDispatchPauseReason(item.pauseReason) : null;

          return (
            <div className="px-1.5" key={item.id}>
              {isEditing ? (
                <div className="flex min-h-10 items-center gap-1">
                  <TextArea
                    fullWidth
                    aria-label="编辑待执行消息"
                    className="min-w-0 flex-1 resize-none px-0 [--textarea-bg-focus:transparent] [--textarea-bg-hover:transparent] [--textarea-bg:transparent]"
                    disabled={isPending}
                    ref={setDraftTextAreaRef}
                    rows={1}
                    value={draft}
                    variant="secondary"
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <Button
                    className="h-7 min-w-0 px-2"
                    isDisabled={isPending}
                    size="sm"
                    variant="tertiary"
                    onPress={() => setEditingId(null)}
                  >
                    取消
                  </Button>
                  <Button
                    className="h-7 min-w-0 px-2"
                    isDisabled={!draft.trim() || draft.trim() === item.prompt}
                    isPending={isPending}
                    size="sm"
                    variant="primary"
                    onPress={() => void handleSave(item)}
                  >
                    保存
                  </Button>
                </div>
              ) : (
                <div className="flex min-h-9 min-w-0 items-center gap-1.5">
                  <span className="w-5 shrink-0 text-xs tabular-nums text-muted">#{index + 1}</span>
                  <Chip className="shrink-0" color="default" size="sm" variant="soft">
                    {DISPATCH_SOURCE_LABELS[item.source]}
                  </Chip>
                  {isPaused ? (
                    <Tooltip delay={0}>
                      <Chip className="shrink-0" color="warning" size="sm" variant="soft">
                        已暂停
                      </Chip>
                      <Tooltip.Content placement="top">{pauseHint}</Tooltip.Content>
                    </Tooltip>
                  ) : (
                    <Chip
                      className="shrink-0"
                      color={isForceNow ? "accent" : "default"}
                      size="sm"
                      variant="soft"
                    >
                      {isForceNow ? "优先排队" : "排队中"}
                    </Chip>
                  )}
                  <p className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {item.prompt || "仅包含附件或引用"}
                    {contextCount > 0 ? (
                      <span className="ml-1.5 text-xs text-muted">
                        · {contextCount} 个附件或引用
                      </span>
                    ) : null}
                  </p>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {isSessionRunning ? (
                      <Tooltip delay={0}>
                        <Button
                          className="h-7 min-w-0 gap-1 px-2 text-muted"
                          isDisabled
                          size="sm"
                          variant="tertiary"
                        >
                          <Play aria-hidden className="size-3" />
                          <span className="hidden sm:inline">立即执行</span>
                        </Button>
                        <Tooltip.Content placement="top">
                          会话运行中，请改用「调整方向」插话或等待当前轮完成
                        </Tooltip.Content>
                      </Tooltip>
                    ) : (
                      <Button
                        className="h-7 min-w-0 gap-1 px-2 text-muted"
                        isDisabled={isBusy}
                        isPending={isPending}
                        size="sm"
                        variant="tertiary"
                        onPress={() => void handleRunNow(item.id)}
                      >
                        <Play aria-hidden className="size-3" />
                        <span className="hidden sm:inline">立即执行</span>
                      </Button>
                    )}
                    <Tooltip delay={0}>
                      <Button
                        isIconOnly
                        aria-label="编辑待执行消息"
                        className="size-7 min-w-7 p-0"
                        isDisabled={isBusy}
                        size="sm"
                        variant="tertiary"
                        onPress={() => {
                          setDraft(item.prompt);
                          setEditingId(item.id);
                        }}
                      >
                        <Pencil className="size-3.5 text-muted" />
                      </Button>
                      <Tooltip.Content placement="top">编辑</Tooltip.Content>
                    </Tooltip>
                    <Tooltip delay={0}>
                      <Button
                        isIconOnly
                        aria-label="取消待执行消息"
                        className="size-7 min-w-7 p-0 text-danger [--button-bg-hover:var(--danger-soft)] [--button-bg-pressed:var(--danger-soft-hover)]"
                        isDisabled={isBusy}
                        size="sm"
                        variant="ghost"
                        onPress={() => void handleCancel(item.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                      <Tooltip.Content placement="top">取消</Tooltip.Content>
                    </Tooltip>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </ScrollShadow>
    </Surface>
  );
}
