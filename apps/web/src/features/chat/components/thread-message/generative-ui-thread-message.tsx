"use client";

import { ChatMessage as ChatMessagePrimitive } from "@agile-avocation/ui-pro";
import { GenerativeUiSurface } from "../../../../components/ai/generative-ui/generative-ui-surface";
import type { ChatGenerativeUiMessage } from "../../data/chat";

export interface GenerativeUiThreadMessageProps {
  message: ChatGenerativeUiMessage;
  onSendPrompt?: (prompt: string) => Promise<void>;
}

export function GenerativeUiThreadMessage({
  message,
  onSendPrompt,
}: GenerativeUiThreadMessageProps) {
  return (
    <ChatMessagePrimitive.Assistant>
      <ChatMessagePrimitive.Body>
        <GenerativeUiSurface
          cacheKey={message.id}
          {...(message.description === undefined ? {} : { description: message.description })}
          {...(message.initialState === undefined ? {} : { initialState: message.initialState })}
          isStreaming={message.isStreaming ?? false}
          {...(onSendPrompt ? { onSendPrompt } : {})}
          {...(message.root === undefined ? {} : { root: message.root })}
          {...(message.title === undefined ? {} : { title: message.title })}
        />
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
