import { ChatMessage as ChatMessagePrimitive } from "@agile-avocation/ui-pro";
import { AssistantMarkdown } from "../../../../components/ai/assistant-markdown";
import type { ChatAssistantMessage } from "../../data/chat";
import { MessageActions } from "../message-actions";
import { TurnFileChanges } from "../turn-file-changes";

export function AssistantThreadMessage({
  canFork = false,
  isForking = false,
  message,
  onForkAtEvent,
}: {
  canFork?: boolean;
  isForking?: boolean;
  message: ChatAssistantMessage;
  onForkAtEvent?: (upToEventSeq: number, includeTargetEvent: boolean) => Promise<void>;
}) {
  return (
    <ChatMessagePrimitive.Assistant className={message.content ? undefined : "!py-0"}>
      <ChatMessagePrimitive.Body>
        {message.content ? (
          <ChatMessagePrimitive.Content>
            <AssistantMarkdown isStreaming={message.isStreaming ?? false}>
              {message.content}
            </AssistantMarkdown>
          </ChatMessagePrimitive.Content>
        ) : null}
        {message.fileChanges?.length && message.turnId ? (
          <TurnFileChanges
            files={message.fileChanges}
            isReverted={message.areFileChangesReverted ?? false}
            sessionId={message.sessionId}
            turnId={message.turnId}
          />
        ) : null}
        {message.actions ? (
          <MessageActions
            content={message.actionContent ?? message.content}
            isForking={isForking}
            {...(canFork && message.forkEventSeq !== undefined && onForkAtEvent
              ? {
                  onFork: () => {
                    if (message.forkEventSeq !== undefined) {
                      void onForkAtEvent(message.forkEventSeq, true);
                    }
                  },
                }
              : {})}
            {...(message.timestamp === undefined ? {} : { timestamp: message.timestamp })}
            timestampPosition="end"
            variant={message.actions}
          />
        ) : null}
      </ChatMessagePrimitive.Body>
    </ChatMessagePrimitive.Assistant>
  );
}
