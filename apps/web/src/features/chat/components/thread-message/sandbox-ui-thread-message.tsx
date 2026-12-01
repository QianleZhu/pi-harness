"use client";

import { ChatMessage as ChatMessagePrimitive } from "@agile-avocation/ui-pro";
import { SandboxUi } from "../../../../components/ai/sandbox-ui/sandbox-ui";
import type { ChatSandboxUiMessage } from "../../data/chat";

export interface SandboxUiThreadMessageProps {
  message: ChatSandboxUiMessage;
  onSendPrompt?: (prompt: string) => Promise<void>;
}

/** 将会话沙箱消息和现有发送动作交给独立的 iframe 渲染器。 */
export function SandboxUiThreadMessage({ message, onSendPrompt }: SandboxUiThreadMessageProps) {
  const title = message.title ?? "沙箱交互视图";
  const placeholder = message.placeholderMessages?.at(-1);
  const stageText = message.isStreaming
    ? (placeholder ??
      (message.htmlComplete
        ? "正在绑定交互脚本"
        : message.cssComplete
          ? "正在构建页面结构"
          : "正在准备样式与布局"))
    : undefined;

  return (
    <ChatMessagePrimitive.Assistant>
      <ChatMessagePrimitive.Body>
        <SandboxUi
          cacheKey={message.id}
          {...(message.css === undefined ? {} : { css: message.css })}
          {...(message.cssComplete === undefined ? {} : { cssComplete: message.cssComplete })}
          {...(message.html === undefined ? {} : { html: message.html })}
          {...(message.htmlComplete === undefined ? {} : { htmlComplete: message.htmlComplete })}
          initialHeight={message.initialHeight}
          {...(message.isStreaming === undefined ? {} : { isStreaming: message.isStreaming })}
          {...(message.jsExpressions === undefined ? {} : { jsExpressions: message.jsExpressions })}
          {...(message.jsFunctions === undefined ? {} : { jsFunctions: message.jsFunctions })}
          {...(onSendPrompt ? { onSendPrompt } : {})}
          {...(stageText === undefined ? {} : { stageText })}
          title={title}
        />
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
