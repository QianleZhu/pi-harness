import { ChevronRight } from "@gravity-ui/icons";
import { Disclosure, Separator, toast } from "@heroui/react";
import {
  type GenerativeUiNode,
  GenerativeUiNodeType,
} from "@pi-harness/agent-runtime/generative-ui";
import type { ForkableEventDescriptor } from "@pi-harness/agent-runtime/session-fork";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useReducedMotion } from "motion/react";
import {
  Fragment,
  forwardRef,
  type MouseEvent,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AssistantMarkdownLinkProvider } from "../../../components/ai/assistant-markdown-link";
import { getCachedSandboxHeight } from "../../../components/ai/sandbox-ui/sandbox-height-cache";
import { SearchHighlightProvider } from "../../../components/ui/search-highlighted-text";
import { type ChatMessage, ChatMessageType } from "../data/chat";
import { useOpenWorkspacePath } from "../hooks/use-open-workspace-path";
import type { ChatSearchTarget } from "../state/chat-search-target-store";
import { getConversationTurnAnchorId } from "../utils/conversation-turns";
import { ThreadMessage } from "./thread-message/index";

export interface ThreadMessageListProps {
  forkableEvents?: ReadonlyMap<number, ForkableEventDescriptor>;
  isForking?: boolean;
  messages: readonly ChatMessage[];
  onBeforeMessageEdit?: () => void;
  onBeforeTurnNavigate?: () => void;
  onForkAtEvent?: (upToEventSeq: number, includeTargetEvent: boolean) => Promise<void>;
  onRetryUserMessage?: (messageEventId: string, prompt: string) => Promise<void>;
  onSearchTargetComplete?: () => void;
  onSendPrompt?: (prompt: string) => Promise<void>;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  searchTarget?: ChatSearchTarget;
  scrollEndThreshold: number;
  workspaceId?: string;
  workspaceRoot?: string;
}

export interface ThreadMessageListHandle {
  getTurnIdAtOffset: (offset: number) => string | null;
  scrollToTurn: (turnId: string) => void;
}

type ThreadMessageListItem =
  | { id: string; kind: "intermediate"; messages: readonly ChatMessage[] }
  | { id: string; kind: "message"; message: ChatMessage };

const intermediateItemsByFirstMessage = new WeakMap<
  ChatMessage,
  Extract<ThreadMessageListItem, { kind: "intermediate" }>
>();

function groupIntermediateMessages(messages: readonly ChatMessage[]): ThreadMessageListItem[] {
  const items: ThreadMessageListItem[] = [];
  for (let index = 0; index < messages.length; ) {
    const message = messages[index];
    if (!message?.isIntermediate || !message.turnId) {
      if (message) items.push({ id: message.id, kind: "message", message });
      index += 1;
      continue;
    }

    const intermediateMessages: ChatMessage[] = [];
    while (
      index < messages.length &&
      messages[index]?.isIntermediate &&
      messages[index]?.turnId === message.turnId
    ) {
      const intermediateMessage = messages[index];
      if (!intermediateMessage) break;
      intermediateMessages.push(intermediateMessage);
      index += 1;
    }
    const previous = intermediateItemsByFirstMessage.get(message);
    if (
      previous &&
      previous.messages.length === intermediateMessages.length &&
      previous.messages.every((item, index) => item === intermediateMessages[index])
    ) {
      items.push(previous);
    } else {
      const item = {
        id: `intermediate-${message.turnId}-${message.id}`,
        kind: "intermediate" as const,
        messages: intermediateMessages,
      };
      intermediateItemsByFirstMessage.set(message, item);
      items.push(item);
    }
  }
  return items;
}

function formatTurnDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function getItemMessage(item: ThreadMessageListItem): ChatMessage | undefined {
  return item.kind === "message" ? item.message : item.messages[0];
}

const ESTIMATED_COMPACT_ITEM_HEIGHT_PX = 48;
const ESTIMATED_LINE_HEIGHT_PX = 24;
const ESTIMATED_CHARS_PER_LINE = 52;
const ESTIMATED_TEXT_PADDING_PX = 28;
const MAX_ESTIMATED_ITEM_HEIGHT_PX = 720;
const MAX_ESTIMATED_GENERATIVE_UI_HEIGHT_PX = 1_400;

function estimateTextHeight(text: string): number {
  if (!text) return ESTIMATED_COMPACT_ITEM_HEIGHT_PX;
  let lines = 0;
  for (const line of text.split("\n")) {
    lines += Math.max(1, Math.ceil(line.length / ESTIMATED_CHARS_PER_LINE));
  }
  return Math.min(
    MAX_ESTIMATED_ITEM_HEIGHT_PX,
    Math.max(
      ESTIMATED_COMPACT_ITEM_HEIGHT_PX,
      lines * ESTIMATED_LINE_HEIGHT_PX + ESTIMATED_TEXT_PADDING_PX,
    ),
  );
}

function estimateGenerativeUiNodeHeight(node: GenerativeUiNode): number {
  switch (node.type) {
    case GenerativeUiNodeType.STACK: {
      if (node.children.length === 0) return 0;
      const childHeights = node.children.map(estimateGenerativeUiNodeHeight);
      if (node.direction === "horizontal") return Math.max(...childHeights);
      return (
        childHeights.reduce((sum, height) => sum + height, 0) + (node.children.length - 1) * 12
      );
    }
    case GenerativeUiNodeType.GRID: {
      if (node.children.length === 0) return 0;
      const columns = Math.max(1, node.columns ?? 2);
      let total = 0;
      for (let index = 0; index < node.children.length; index += columns) {
        const rowSlice = node.children.slice(index, index + columns);
        total += Math.max(...rowSlice.map(estimateGenerativeUiNodeHeight));
        if (index > 0) total += 12;
      }
      return total;
    }
    case GenerativeUiNodeType.CARD: {
      const headerHeight = node.title || node.description ? 52 : 0;
      const bodyHeight = node.children.reduce(
        (sum, child) => sum + estimateGenerativeUiNodeHeight(child),
        0,
      );
      const gapsHeight = Math.max(0, node.children.length - 1) * 12;
      const footerHeight = node.footer?.length ? 44 : 0;
      return 32 + headerHeight + bodyHeight + gapsHeight + footerHeight;
    }
    case GenerativeUiNodeType.TABS: {
      const activeTab =
        (node.defaultTab ? node.tabs.find((tab) => tab.id === node.defaultTab) : undefined) ??
        node.tabs[0];
      const panelHeight = activeTab
        ? activeTab.children.reduce(
            (sum, child) => sum + estimateGenerativeUiNodeHeight(child),
            0,
          ) +
          Math.max(0, activeTab.children.length - 1) * 12
        : 0;
      return 48 + panelHeight;
    }
    case GenerativeUiNodeType.TABLE:
      return 44 + node.rows.length * 42;
    case GenerativeUiNodeType.CHART:
      return (node.title ? 32 : 0) + 236;
    case GenerativeUiNodeType.STAT:
      return 86;
    case GenerativeUiNodeType.LIST:
      return Math.max(40, node.items.length * 48);
    case GenerativeUiNodeType.TEXT:
      return estimateTextHeight(node.content);
    case GenerativeUiNodeType.INPUT:
      return node.inputType === "textarea" ? 104 : 64;
    case GenerativeUiNodeType.SELECT:
      return 64;
    case GenerativeUiNodeType.SWITCH:
      return 48;
    case GenerativeUiNodeType.BUTTON:
      return 36;
    case GenerativeUiNodeType.BADGE:
      return 28;
    case GenerativeUiNodeType.DIVIDER:
      return 12;
  }
}

function estimateItemSize(item: ThreadMessageListItem | undefined): number {
  if (!item) return ESTIMATED_COMPACT_ITEM_HEIGHT_PX;
  if (item.kind === "intermediate") return ESTIMATED_COMPACT_ITEM_HEIGHT_PX;
  const { message } = item;
  switch (message.type) {
    case ChatMessageType.ASSISTANT:
    case ChatMessageType.USER:
    case ChatMessageType.ERROR:
      return estimateTextHeight(message.content);
    case ChatMessageType.PLAN_REVIEW:
      return Math.min(280, estimateTextHeight(message.planMarkdown));
    case ChatMessageType.GENERATIVE_UI: {
      if (!message.root) return 140;
      const headerHeight = message.title || message.description ? 56 : 0;
      const contentHeight = estimateGenerativeUiNodeHeight(message.root);
      return Math.min(
        MAX_ESTIMATED_GENERATIVE_UI_HEIGHT_PX,
        Math.max(120, headerHeight + contentHeight + 36),
      );
    }
    case ChatMessageType.SANDBOX_UI:
      // 复用 iframe 上次实测高度，虚拟行挂载后由 measureElement 接管。
      return (getCachedSandboxHeight(message.id) ?? message.initialHeight) + 56;
    case ChatMessageType.CODE:
      return estimateTextHeight(message.code);
    default:
      return ESTIMATED_COMPACT_ITEM_HEIGHT_PX;
  }
}

const SearchTargetMessage = memo(function SearchTargetMessage({
  forkableEvents,
  isForking = false,
  isLastUserMessage = false,
  message,
  onComplete,
  onEditingChange,
  onForkAtEvent,
  onRetryUserMessage,
  onSendPrompt,
  query,
  targetMessageId,
}: {
  forkableEvents?: ReadonlyMap<number, ForkableEventDescriptor>;
  isForking?: boolean;
  isLastUserMessage?: boolean;
  message: ChatMessage;
  onComplete?: () => void;
  onEditingChange?: (isEditing: boolean) => void;
  onForkAtEvent?: (upToEventSeq: number, includeTargetEvent: boolean) => Promise<void>;
  onRetryUserMessage?: (messageEventId: string, prompt: string) => Promise<void>;
  onSendPrompt?: (prompt: string) => Promise<void>;
  query: string;
  targetMessageId: string | null;
}) {
  if (message.id !== targetMessageId) {
    return (
      <ThreadMessage
        {...(forkableEvents ? { forkableEvents } : {})}
        isForking={isForking}
        isLastUserMessage={isLastUserMessage}
        message={message}
        {...(onEditingChange ? { onEditingChange } : {})}
        {...(onForkAtEvent ? { onForkAtEvent } : {})}
        {...(onRetryUserMessage ? { onRetryUserMessage } : {})}
        {...(onSendPrompt ? { onSendPrompt } : {})}
      />
    );
  }
  return (
    <div data-search-target="true">
      <SearchHighlightProvider query={query} {...(onComplete ? { onComplete } : {})}>
        <ThreadMessage
          {...(forkableEvents ? { forkableEvents } : {})}
          isForking={isForking}
          isLastUserMessage={isLastUserMessage}
          message={message}
          {...(onEditingChange ? { onEditingChange } : {})}
          {...(onForkAtEvent ? { onForkAtEvent } : {})}
          {...(onRetryUserMessage ? { onRetryUserMessage } : {})}
          {...(onSendPrompt ? { onSendPrompt } : {})}
        />
      </SearchHighlightProvider>
    </div>
  );
});

const IntermediateTurn = memo(function IntermediateTurn({
  messages,
  onSearchTargetComplete,
  searchQuery,
  targetMessageId,
}: {
  messages: readonly ChatMessage[];
  onSearchTargetComplete?: () => void;
  searchQuery: string;
  targetMessageId: string | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const durationMs = messages[0]?.turnDurationMs;

  useEffect(() => {
    if (messages.some((message) => message.id === targetMessageId)) setIsOpen(true);
  }, [messages, targetMessageId]);

  return (
    <Disclosure isExpanded={isOpen} onExpandedChange={setIsOpen}>
      <Disclosure.Heading>
        <Disclosure.Trigger className="group flex min-h-7 items-center gap-1 p-0 text-[13.5px] text-muted hover:text-foreground">
          <span>已处理</span>
          {durationMs === undefined ? null : (
            <span className="tabular-nums">{formatTurnDuration(durationMs)}</span>
          )}
          <ChevronRight
            aria-hidden
            className="size-3.5 opacity-60 transition-transform duration-200 group-aria-expanded:rotate-90 motion-reduce:transition-none"
          />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Separator className="-mb-2 origin-top scale-y-50" variant="tertiary" />
      <Disclosure.Content>
        <Disclosure.Body style={{ paddingInline: 0 }}>
          <div className="flex flex-col gap-2 pt-2">
            {messages.map((message) => (
              <SearchTargetMessage
                key={message.id}
                message={message}
                query={searchQuery}
                targetMessageId={targetMessageId}
                {...(onSearchTargetComplete ? { onComplete: onSearchTargetComplete } : {})}
              />
            ))}
          </div>
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  );
});

const ThreadMessageListInner = forwardRef<ThreadMessageListHandle, ThreadMessageListProps>(
  function ThreadMessageList(
    {
      forkableEvents,
      isForking = false,
      messages,
      onBeforeMessageEdit,
      onBeforeTurnNavigate,
      onForkAtEvent,
      onRetryUserMessage,
      onSearchTargetComplete,
      onSendPrompt,
      scrollContainerRef,
      scrollEndThreshold,
      searchTarget,
      workspaceId,
      workspaceRoot,
    },
    ref,
  ) {
    const [hoveredTurnId, setHoveredTurnId] = useState<string | null>(null);
    const [isEditingMessage, setIsEditingMessage] = useState(false);
    const listRef = useRef<HTMLDivElement>(null);
    const shouldReduceMotion = useReducedMotion();
    const { activeTailMessages, virtualizableMessages } = useMemo(() => {
      const lastMessage = messages.at(-1);
      if (lastMessage?.type !== ChatMessageType.LOADING) {
        return {
          activeTailMessages: [] as readonly ChatMessage[],
          virtualizableMessages: messages,
        };
      }
      const activeTurnId = lastMessage.turnId;
      const firstActiveIndex = activeTurnId
        ? messages.findIndex((message) => message.turnId === activeTurnId)
        : -1;
      const splitIndex = firstActiveIndex >= 0 ? firstActiveIndex : messages.length - 1;
      return {
        activeTailMessages: messages.slice(splitIndex),
        virtualizableMessages: messages.slice(0, splitIndex),
      };
    }, [messages]);
    const items = useMemo(
      () => groupIntermediateMessages(virtualizableMessages),
      [virtualizableMessages],
    );
    const lastUserMessageId = messages.findLast(
      (message) => message.type === ChatMessageType.USER,
    )?.id;
    const isVirtualized = scrollContainerRef !== undefined;
    const hasActiveTail = activeTailMessages.length > 0;
    const handleEditingChange = useCallback(
      (isEditing: boolean) => {
        if (isEditing) onBeforeMessageEdit?.();
        setIsEditingMessage(isEditing);
      },
      [onBeforeMessageEdit],
    );
    const { turnIdByItemIndex, turnItemIndexById } = useMemo(() => {
      const turnIdByItemIndex: Array<string | null> = [];
      const turnItemIndexById = new Map<string, number>();
      let currentTurnId: string | null = null;

      for (const [index, item] of items.entries()) {
        const message = getItemMessage(item);
        if (message?.type === ChatMessageType.USER) {
          currentTurnId = message.id;
          turnItemIndexById.set(message.id, index);
        }
        turnIdByItemIndex.push(currentTurnId);
      }

      return { turnIdByItemIndex, turnItemIndexById };
    }, [items]);
    const getItemKey = useCallback((index: number) => items[index]?.id ?? index, [items]);
    const estimateSize = useCallback((index: number) => estimateItemSize(items[index]), [items]);
    const virtualizer = useVirtualizer({
      anchorTo: isEditingMessage || hasActiveTail ? "start" : "end",
      count: isVirtualized ? items.length : 0,
      directDomUpdates: true,
      enabled: isVirtualized,
      estimateSize,
      getItemKey,
      getScrollElement: () => scrollContainerRef?.current ?? null,
      initialOffset: () => items.reduce((total, item) => total + estimateItemSize(item), 80),
      initialRect: { height: 1, width: 1 },
      overscan: 8,
      paddingEnd: 0,
      paddingStart: 40,
      scrollPaddingStart: 40,
      scrollEndThreshold,
      useFlushSync: false,
    });
    // 向上回看历史时，视口上方的重型组件（如 HeroUI Table / 图表）在重挂载或两段式测量中
    // 高度二次变化时，默认规则会因 scrollDirection === "backward" 跳过补偿，导致当前视口跳动。
    // 这里统一确保严格位于视口上方的条目高度变化始终补偿 scrollTop。
    useLayoutEffect(() => {
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
        const scrollOffset = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
        if (!instance.itemSizeCache.has(item.key)) {
          return item.start < scrollOffset;
        }
        return item.end <= scrollOffset;
      };
    }, [virtualizer]);
    const targetMessageId = useMemo(() => {
      if (!searchTarget?.messageEventId) return null;
      const query = searchTarget.query.toLocaleLowerCase();
      const candidates = messages.filter(
        (message) => message.sourceEventId === searchTarget.messageEventId,
      );
      return (
        candidates.find(
          (message) =>
            (message.type === ChatMessageType.USER || message.type === ChatMessageType.ASSISTANT) &&
            message.content.toLocaleLowerCase().includes(query),
        )?.id ??
        candidates.find(
          (message) =>
            message.type === ChatMessageType.USER || message.type === ChatMessageType.ASSISTANT,
        )?.id ??
        null
      );
    }, [messages, searchTarget]);
    const targetItemIndex = useMemo(
      () =>
        targetMessageId === null
          ? -1
          : items.findIndex((item) =>
              item.kind === "message"
                ? item.message.id === targetMessageId
                : item.messages.some((message) => message.id === targetMessageId),
            ),
      [items, targetMessageId],
    );

    useLayoutEffect(() => {
      if (!searchTarget) return;
      if (targetMessageId === null || targetItemIndex < 0) {
        onSearchTargetComplete?.();
        return;
      }

      onBeforeTurnNavigate?.();
      if (isVirtualized) virtualizer.scrollToIndex(targetItemIndex, { align: "center" });
      const scrollTimeout = window.setTimeout(() => {
        listRef.current?.querySelector('[data-search-target="true"]')?.scrollIntoView({
          behavior: shouldReduceMotion ? "auto" : "smooth",
          block: "center",
        });
      }, 180);
      const completionTimeout = window.setTimeout(() => onSearchTargetComplete?.(), 2_800);

      return () => {
        window.clearTimeout(scrollTimeout);
        window.clearTimeout(completionTimeout);
      };
    }, [
      isVirtualized,
      onBeforeTurnNavigate,
      onSearchTargetComplete,
      searchTarget,
      shouldReduceMotion,
      targetItemIndex,
      targetMessageId,
      virtualizer,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        getTurnIdAtOffset: (offset) => {
          const item = virtualizer.getVirtualItemForOffset(offset);
          return item ? (turnIdByItemIndex[item.index] ?? null) : null;
        },
        scrollToTurn: (turnId) => {
          const index = turnItemIndexById.get(turnId);
          if (index !== undefined) {
            onBeforeTurnNavigate?.();
            virtualizer.scrollToIndex(index, { align: "start" });
          }
        },
      }),
      [onBeforeTurnNavigate, turnIdByItemIndex, turnItemIndexById, virtualizer],
    );

    const openWorkspacePath = useOpenWorkspacePath();

    const handleClickCapture = (event: MouseEvent<HTMLDivElement>) => {
      if (!(event.target instanceof Element)) return;
      const path = event.target.closest<HTMLAnchorElement>("a[data-local-path]")?.dataset.localPath;
      if (!path) return;
      event.preventDefault();
      if (!workspaceId) {
        toast.danger("无法确定文件所属的 Workspace");
        return;
      }
      openWorkspacePath(workspaceId, path);
    };

    const renderItem = (item: ThreadMessageListItem, index: number, isVirtualItem: boolean) => {
      const message = getItemMessage(item);
      const turnId = turnIdByItemIndex[index] ?? null;
      const previousItem = items[index - 1];
      const previousMessage = previousItem ? getItemMessage(previousItem) : undefined;
      const startsNewTurn =
        index > 0 &&
        (message?.type === ChatMessageType.USER || previousMessage?.type === ChatMessageType.USER);
      const turnAnchorId =
        message?.type === ChatMessageType.USER
          ? getConversationTurnAnchorId(message.id)
          : undefined;

      return (
        // biome-ignore lint/a11y/noStaticElementInteractions: hover only reveals actions; keyboard focus is handled by the action controls.
        <div
          className={
            isVirtualItem
              ? startsNewTurn
                ? "pt-6 pb-2"
                : "pb-2"
              : startsNewTurn
                ? "mt-6 scroll-mt-10"
                : turnAnchorId
                  ? "scroll-mt-10"
                  : undefined
          }
          data-turn-hovered={turnId !== null && turnId === hoveredTurnId}
          id={turnAnchorId}
          onMouseEnter={() => setHoveredTurnId(turnId)}
          onMouseLeave={() => setHoveredTurnId(null)}
        >
          {item.kind === "message" ? (
            <SearchTargetMessage
              {...(forkableEvents ? { forkableEvents } : {})}
              isForking={isForking}
              isLastUserMessage={item.message.id === lastUserMessageId}
              message={item.message}
              onEditingChange={handleEditingChange}
              {...(onForkAtEvent ? { onForkAtEvent } : {})}
              {...(onRetryUserMessage ? { onRetryUserMessage } : {})}
              {...(onSendPrompt ? { onSendPrompt } : {})}
              query={searchTarget?.query ?? ""}
              targetMessageId={targetMessageId}
              {...(onSearchTargetComplete ? { onComplete: onSearchTargetComplete } : {})}
            />
          ) : (
            <IntermediateTurn
              messages={item.messages}
              searchQuery={searchTarget?.query ?? ""}
              targetMessageId={targetMessageId}
              {...(onSearchTargetComplete ? { onSearchTargetComplete } : {})}
            />
          )}
        </div>
      );
    };

    const renderTailMessage = (message: ChatMessage, index: number) => {
      const previousMessage =
        index === 0 ? virtualizableMessages.at(-1) : activeTailMessages[index - 1];
      const startsNewTurn =
        previousMessage !== undefined &&
        (message.type === ChatMessageType.USER || previousMessage.type === ChatMessageType.USER);
      const turnAnchorId =
        message.type === ChatMessageType.USER ? getConversationTurnAnchorId(message.id) : undefined;
      const turnId =
        message.type === ChatMessageType.USER ? message.id : (lastUserMessageId ?? null);

      return (
        // biome-ignore lint/a11y/noStaticElementInteractions: hover only reveals actions; keyboard focus is handled by the action controls.
        <div
          className={
            startsNewTurn ? "mt-6 scroll-mt-10" : turnAnchorId ? "scroll-mt-10" : undefined
          }
          data-turn-hovered={turnId !== null && turnId === hoveredTurnId}
          id={turnAnchorId}
          key={message.id}
          onMouseEnter={() => setHoveredTurnId(turnId)}
          onMouseLeave={() => setHoveredTurnId(null)}
        >
          <SearchTargetMessage
            {...(forkableEvents ? { forkableEvents } : {})}
            isForking={isForking}
            isLastUserMessage={message.id === lastUserMessageId}
            message={message}
            onEditingChange={handleEditingChange}
            {...(onForkAtEvent ? { onForkAtEvent } : {})}
            {...(onRetryUserMessage ? { onRetryUserMessage } : {})}
            {...(onSendPrompt ? { onSendPrompt } : {})}
            query={searchTarget?.query ?? ""}
            targetMessageId={targetMessageId}
            {...(onSearchTargetComplete ? { onComplete: onSearchTargetComplete } : {})}
          />
        </div>
      );
    };

    return (
      <AssistantMarkdownLinkProvider workspaceId={workspaceId} workspaceRoot={workspaceRoot}>
        <div ref={listRef} onClickCapture={handleClickCapture}>
          {isVirtualized ? (
            <>
              <div
                className="relative mx-auto w-full max-w-[714px] px-4"
                ref={virtualizer.containerRef}
              >
                {virtualizer.getVirtualItems().map((virtualItem) => {
                  const item = items[virtualItem.index];
                  if (!item) return null;

                  return (
                    <div
                      className="absolute top-0 right-4 left-4"
                      data-index={virtualItem.index}
                      key={virtualItem.key}
                      ref={virtualizer.measureElement}
                    >
                      {renderItem(item, virtualItem.index, true)}
                    </div>
                  );
                })}
              </div>
              <div
                className={`mx-auto flex w-full max-w-[714px] flex-col gap-2 px-4 pb-20${
                  items.length === 0 ? " pt-10" : ""
                }`}
              >
                {activeTailMessages.map(renderTailMessage)}
              </div>
            </>
          ) : (
            <div className="mx-auto flex w-full max-w-[714px] flex-col gap-2 px-4 pt-10 pb-20">
              {items.map((item, index) => (
                <Fragment key={item.id}>{renderItem(item, index, false)}</Fragment>
              ))}
              {activeTailMessages.map(renderTailMessage)}
            </div>
          )}
        </div>
      </AssistantMarkdownLinkProvider>
    );
  },
);

export const ThreadMessageList = memo(ThreadMessageListInner);
