"use client";

import { ChatMessage as ChatMessagePrimitive, TextShimmer } from "@agile-avocation/ui-pro";
import { Code } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
import type { ChatSandboxUiMessage } from "../../data/chat";

export interface SandboxUiThreadMessageProps {
  message: ChatSandboxUiMessage;
  onSendPrompt?: (prompt: string) => Promise<void>;
}

export function SandboxUiThreadMessage({ message }: SandboxUiThreadMessageProps) {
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
            {stageText ? (
              <TextShimmer className="ml-auto text-xs leading-none">{stageText}</TextShimmer>
            ) : null}
          </Card.Header>
          <Card.Content className="px-4 pb-4">
            <div
              className="flex w-full items-center justify-center rounded-xl bg-surface text-xs text-muted"
              style={{ minHeight: `${Math.min(message.initialHeight, 240)}px` }}
            >
              {message.html
                ? `沙箱资源已就绪（HTML ${message.html.length} 字符${message.css ? ` / CSS ${message.css.length} 字符` : ""}）`
                : "等待沙箱内容…"}
            </div>
          </Card.Content>
        </Card>
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
