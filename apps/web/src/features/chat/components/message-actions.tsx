"use client";

import { ChatMessage, ChatMessageActions } from "@agile-avocation/ui-pro";
import { CodeFork, Pencil } from "@gravity-ui/icons";
import { toast } from "@heroui/react";
import { formatMessageTimestamp } from "../utils/format-message-timestamp";

interface MessageActionsProps {
  content: string;
  isForking?: boolean;
  onEdit?: () => void;
  onFork?: () => void;
  timestamp?: number;
  timestampPosition: "start" | "end";
  variant: "full" | "minimal" | "timestamp";
}

export function MessageActions({
  content,
  isForking = false,
  onEdit,
  onFork,
  timestamp,
  timestampPosition,
  variant,
}: MessageActionsProps) {
  const handleCopy = () => {
    if (!navigator.clipboard) {
      toast.danger("复制失败，请重试");
      return;
    }
    void navigator.clipboard.writeText(content).catch(() => {
      toast.danger("复制失败，请重试");
    });
  };

  const timestampDate = timestamp === undefined ? null : new Date(timestamp);
  const timestampLabel = timestamp === undefined ? "" : formatMessageTimestamp(timestamp);
  const timestampElement =
    timestampDate && timestampLabel ? (
      <time
        className="mx-1 self-center text-xs font-normal tabular-nums text-foreground/40"
        dateTime={timestampDate.toISOString()}
      >
        {timestampLabel}
      </time>
    ) : null;

  return (
    <ChatMessageActions>
      {timestampPosition === "start" ? timestampElement : null}
      {variant === "timestamp" ? null : (
        <ChatMessageActions.Copy aria-label="复制消息" tooltip="复制" onPress={handleCopy} />
      )}
      {onEdit ? (
        <ChatMessage.Action aria-label="编辑消息" tooltip="编辑" onPress={onEdit}>
          <Pencil aria-hidden className="size-4" />
        </ChatMessage.Action>
      ) : null}
      {onFork ? (
        <ChatMessage.Action
          aria-label="从此试运行"
          isDisabled={isForking}
          tooltip="从此试运行"
          onPress={onFork}
        >
          <CodeFork aria-hidden className="size-4" />
        </ChatMessage.Action>
      ) : null}
      {timestampPosition === "end" ? timestampElement : null}
    </ChatMessageActions>
  );
}
