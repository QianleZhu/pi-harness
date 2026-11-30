"use client";

import { ChatMessage as ChatMessagePrimitive, TextShimmer } from "@agile-avocation/ui-pro";
import { Code } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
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
        <Card className="w-full gap-0 overflow-hidden p-0" variant="secondary">
          <Card.Header className="flex-row items-center gap-2 px-4 py-3">
            <Code aria-hidden className="size-4 shrink-0 text-accent" />
            <Card.Title className="text-sm font-medium">{title}</Card.Title>
            {stageText && message.html ? (
              <TextShimmer className="ml-auto text-xs leading-none">{stageText}</TextShimmer>
            ) : null}
          </Card.Header>
          <Card.Content className="px-4 pb-4">
            <SandboxUi
              {...message}
              cacheKey={message.id}
              title={title}
              {...(stageText ? { stageText } : {})}
              {...(onSendPrompt ? { onSendPrompt } : {})}
            />
          </Card.Content>
        </Card>
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
