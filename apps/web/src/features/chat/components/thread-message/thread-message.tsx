"use client";

import type { ForkableEventDescriptor } from "@pi-harness/agent-runtime/session-fork";
import { memo } from "react";
import type { ChatMessage } from "../../data/chat";
import { MESSAGE_RENDER_STRATEGIES } from "./message-render-strategies";

export interface ThreadMessageProps {
  forkableEvents?: ReadonlyMap<number, ForkableEventDescriptor>;
  isForking?: boolean;
  isLastUserMessage?: boolean;
  message: ChatMessage;
  onEditingChange?: (isEditing: boolean) => void;
  onForkAtEvent?: (upToEventSeq: number, includeTargetEvent: boolean) => Promise<void>;
  onRetryUserMessage?: (messageEventId: string, prompt: string) => Promise<void>;
  onSendPrompt?: (prompt: string) => Promise<void>;
}

export const ThreadMessage = memo(function ThreadMessage({
  forkableEvents,
  isForking = false,
  isLastUserMessage = false,
  message,
  onEditingChange,
  onForkAtEvent,
  onRetryUserMessage,
  onSendPrompt,
}: ThreadMessageProps) {
  return MESSAGE_RENDER_STRATEGIES[message.type](message, {
    ...(forkableEvents ? { forkableEvents } : {}),
    isForking,
    isLastUserMessage,
    ...(onEditingChange ? { onEditingChange } : {}),
    ...(onForkAtEvent ? { onForkAtEvent } : {}),
    ...(onRetryUserMessage ? { onRetryUserMessage } : {}),
    ...(onSendPrompt ? { onSendPrompt } : {}),
  });
});
