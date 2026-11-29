"use client";

import { ChatMessage as ChatMessagePrimitive, TextShimmer } from "@agile-avocation/ui-pro";
import { LayoutCells } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
import type { ChatGenerativeUiMessage } from "../../data/chat";

export interface GenerativeUiThreadMessageProps {
  message: ChatGenerativeUiMessage;
  onSendPrompt?: (prompt: string) => Promise<void>;
}

export function GenerativeUiThreadMessage({ message }: GenerativeUiThreadMessageProps) {
  const title = message.title ?? "交互视图";

  return (
    <ChatMessagePrimitive.Assistant>
      <ChatMessagePrimitive.Body>
        <Card className="w-full gap-0 overflow-hidden p-0" variant="secondary">
          <Card.Header className="flex-row items-center gap-2 px-4 py-3">
            <LayoutCells aria-hidden className="size-4 shrink-0 text-accent" />
            <Card.Title className="text-sm font-medium">{title}</Card.Title>
            {message.isStreaming ? (
              <TextShimmer className="ml-auto text-xs leading-none">正在构建界面</TextShimmer>
            ) : null}
          </Card.Header>
          <Card.Content className="px-4 pb-4">
            {message.description ? (
              <p className="mb-2 text-sm text-muted">{message.description}</p>
            ) : null}
            <p className="text-xs text-muted">
              {message.root
                ? `已解析根组件：${message.root.type}`
                : message.isStreaming
                  ? "正在接收组件结构…"
                  : "组件结构解析失败，无法渲染该视图。"}
            </p>
          </Card.Content>
        </Card>
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
