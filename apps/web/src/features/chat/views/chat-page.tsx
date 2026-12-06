"use client";

import { ChatConversation, ChatMessage as ChatMessagePrimitive } from "@agile-avocation/ui-pro";
import { CodeFork, FolderFlows } from "@gravity-ui/icons";
import { Button, Chip, Skeleton, Tooltip, toast } from "@heroui/react";
import type { ApprovalResponseDecision } from "@pi-harness/agent-runtime/harness-event";
import {
  HarnessEventType,
  selectActiveSessionEvents,
} from "@pi-harness/agent-runtime/harness-event";
import { collectForkableEvents } from "@pi-harness/agent-runtime/session-fork";
import type { ThinkingLevel } from "@pi-harness/agent-runtime/thinking-level";
import type { RunUserInput, UserInputSubmission } from "@pi-harness/agent-runtime/user-input";
import { BusySubmitBehavior, type QueuedRunInput } from "@pi-harness/agent-runtime/user-input";
import {
  ApprovalPolicy,
  type ApprovalPolicy as ApprovalPolicyValue,
} from "@pi-harness/policy/approval-policy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BOARD_TASK_STATUS_LABELS,
  BoardTaskStatus,
  BoardViewMode,
  boardTaskListQueryOptions,
  cancelDispatchQueueItem,
  DispatchDeliveryMode,
  DispatchQueueList,
  DispatchQueueSubmitAction,
  dispatchQueueQueryKeys,
  dispatchQueueQueryOptions,
  resumeAllDispatchQueue,
  runDispatchQueueItemNow,
  SessionRunDispatchStatus,
  updateDispatchQueueItem,
} from "../../board";
import { appSettingsQueryOptions } from "../../settings";
import {
  abortSessionRun,
  abortSubAgent,
  followUpSessionRun,
  removeQueuedSessionRunInput,
  resolveToolApproval,
  resolveUserInput,
  retrySessionUserMessage,
  type Session,
  type SessionSnapshot,
  type SessionSnapshotEventMetadata,
  type StartSessionRunResult,
  startSessionRun,
  steerQueuedSessionRunInput,
  steerSessionRun,
  updateQueuedSessionRunInput,
  updateSessionApprovalPolicy,
  updateSessionModel,
} from "../api/session-api";
import {
  queuedSessionRunInputsQueryOptions,
  sessionQueryKeys,
  sessionSnapshotQueryOptions,
} from "../api/session-queries";
import { ChatComposer, type ChatComposerProps } from "../components/chat-composer";
import { ChatNavbarActions } from "../components/chat-navbar-actions";
import { ChatTraceView } from "../components/chat-trace-view";
import { CommandTasksPopover } from "../components/command-tasks-popover";
import { ConversationTurnToc } from "../components/conversation-turn-toc";
import { SessionApprovalPolicyMenu } from "../components/session-approval-policy-menu";
import { ThreadMessageList, type ThreadMessageListHandle } from "../components/thread-message-list";
import { ToolApprovalCard } from "../components/tool-approval-card";
import { UserInputCard } from "../components/user-input-card";
import { WorkingStatePanel } from "../components/working-state-panel";
import { WorkspaceFilesView } from "../components/workspace-files-view";
import { ChatPageView } from "../constants/chat-page-view";
import { CHAT_AUTO_SCROLL_THRESHOLD_PX } from "../constants/chat-scroll";
import { type ChatMessage, ChatMessageType } from "../data/chat";
import { useForkSession } from "../hooks/use-fork-session";
import { useSessionEvents } from "../hooks/use-session-events";
import { useChatPageViewStore } from "../state/chat-page-view-store";
import { useChatSearchTargetStore } from "../state/chat-search-target-store";
import {
  findActiveRunId,
  optimisticUserInputToMessage,
  sessionEventsToMessages,
} from "../utils/session-messages";
import {
  clearOptimisticUserInput,
  selectSessionEventCursor,
  selectSessionEventMetadata,
  stageOptimisticUserInput,
} from "../utils/session-snapshot";
import { summarizeSessionUsage } from "../utils/session-usage";
import { findPendingUserInput } from "../utils/session-user-input";
import { readSessionWorkingState } from "../utils/session-working-state";

const CHAT_VIEW_TRANSITION = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1],
} as const;
const EMPTY_SESSION_EVENTS = [] as const;
const EMPTY_QUEUED_INPUTS: readonly QueuedRunInput[] = [];
const EMPTY_SESSION_EVENT_METADATA: SessionSnapshotEventMetadata = {
  changedRunIds: new Set(),
  stableEvents: EMPTY_SESSION_EVENTS,
  transientByKey: new Map(),
};

export interface ChatPageProps {
  sessionId: string;
}

export function ChatPageSkeleton() {
  const shouldReduceMotion = useReducedMotion();

  return (
    <div
      aria-busy
      className={`relative z-30 flex h-[calc(100svh-var(--chat-navbar-height,64px))] flex-col overflow-hidden bg-background ${
        shouldReduceMotion ? "" : "skeleton--shimmer"
      }`}
      role="status"
    >
      <span className="sr-only">正在加载会话</span>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="mx-auto flex w-full max-w-[714px] flex-col gap-2 px-4 pt-10 pb-12">
          <ChatMessagePrimitive.User>
            <ChatMessagePrimitive.Bubble className="w-[min(72%,26rem)]">
              <ChatMessagePrimitive.Content>
                <Skeleton animationType="none" aria-hidden className="h-4 w-full rounded-full" />
              </ChatMessagePrimitive.Content>
            </ChatMessagePrimitive.Bubble>
          </ChatMessagePrimitive.User>

          <div className="mt-6">
            <ChatMessagePrimitive.Assistant>
              <ChatMessagePrimitive.Body>
                <ChatMessagePrimitive.Content className="flex flex-col gap-3 py-1">
                  <Skeleton animationType="none" aria-hidden className="h-4 w-full rounded-full" />
                  <Skeleton animationType="none" aria-hidden className="h-4 w-[82%] rounded-full" />
                  <Skeleton animationType="none" aria-hidden className="h-4 w-[58%] rounded-full" />
                </ChatMessagePrimitive.Content>
              </ChatMessagePrimitive.Body>
            </ChatMessagePrimitive.Assistant>
          </div>
        </div>
      </div>

      <div className="relative z-10 shrink-0 bg-background px-4 pb-2">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-full h-16 bg-linear-to-b from-transparent to-background"
        />
        <div className="mx-auto w-full max-w-[714px]">
          <div className="flex min-h-[120px] flex-col justify-between rounded-[32px] bg-field p-4 shadow-field">
            <Skeleton animationType="none" aria-hidden className="h-4 w-44 rounded-full" />
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <Skeleton animationType="none" aria-hidden className="size-8 rounded-full" />
                <Skeleton
                  animationType="none"
                  aria-hidden
                  className="h-8 w-24 rounded-full sm:w-32"
                />
                <Skeleton
                  animationType="none"
                  aria-hidden
                  className="hidden h-8 w-36 rounded-full sm:block"
                />
              </div>
              <Skeleton animationType="none" aria-hidden className="size-8 shrink-0 rounded-full" />
            </div>
          </div>
          <Skeleton
            animationType="none"
            aria-hidden
            className="mx-auto mt-3 h-3 w-48 rounded-full"
          />
        </div>
      </div>
    </div>
  );
}

export function ChatPage({ sessionId }: ChatPageProps) {
  const queryClient = useQueryClient();
  const activeView = useChatPageViewStore((state) => state.activeView);
  const snapshotQuery = useQuery(sessionSnapshotQueryOptions(sessionId));
  const appSettingsQuery = useQuery(appSettingsQueryOptions());
  const dispatchQueueQuery = useQuery(dispatchQueueQueryOptions({ sessionId }));
  const boardTasksQuery = useQuery(boardTaskListQueryOptions(false));
  const linkedBoardTask = useMemo(
    () =>
      (boardTasksQuery.data ?? []).find((task) =>
        task.sessions.some((session) => session.sessionId === sessionId),
      ) ?? null,
    [boardTasksQuery.data, sessionId],
  );
  //获取当前会话的全部消息
  const snapshot = snapshotQuery.data;
  const isSnapshotReady = snapshot !== undefined;
  //SSE连接获取流式消息
  useSessionEvents(
    sessionId,
    snapshot ? selectSessionEventCursor(snapshot) : 0,
    true,
    false,
    isSnapshotReady,
    snapshot?.lastPersistedSeq ?? 0,
  );
  const clearSearchTarget = useChatSearchTargetStore((state) => state.clearTarget);
  const searchTarget = useChatSearchTargetStore((state) =>
    state.target?.sessionId === sessionId ? state.target : null,
  );
  const shouldReduceMotion = useReducedMotion();
  const transition = shouldReduceMotion ? { duration: 0 } : CHAT_VIEW_TRANSITION;
  const eventMetadata = snapshot
    ? selectSessionEventMetadata(snapshot)
    : EMPTY_SESSION_EVENT_METADATA;
  const events = eventMetadata.stableEvents;
  const stateEvents = eventMetadata.stableEvents;
  const activeEvents = useMemo(() => selectActiveSessionEvents(stateEvents), [stateEvents]);
  const projectedMessages = useMemo(() => sessionEventsToMessages(eventMetadata), [eventMetadata]);
  const messages = useMemo(() => {
    if (!snapshot?.optimisticUserInputs?.length) return projectedMessages;
    const optimisticMessages = snapshot.optimisticUserInputs.map(optimisticUserInputToMessage);
    const loadingIndex = projectedMessages.findLastIndex(
      (message) => message.type === ChatMessageType.LOADING,
    );
    //这里是正在输出的情况, 将用户信息插入到加载前面
    if (loadingIndex >= 0) {
      return [
        ...projectedMessages.slice(0, loadingIndex),
        ...optimisticMessages,
        ...projectedMessages.slice(loadingIndex),
      ];
    }
    const latestOptimisticInput = snapshot.optimisticUserInputs.at(-1);
    const loadingMessage = {
      id: `loading-${latestOptimisticInput?.id ?? sessionId}`,
      label: "正在处理…",
      type: ChatMessageType.LOADING,
    } satisfies ChatMessage;
    //还没输出
    return [...projectedMessages, ...optimisticMessages, loadingMessage];
  }, [projectedMessages, sessionId, snapshot?.optimisticUserInputs]);
  const lastConversationTurnId = messages.findLast(
    (message) => message.type === ChatMessageType.USER,
  )?.id;
  const usage = useMemo(() => summarizeSessionUsage(activeEvents), [activeEvents]);
  const workingState = useMemo(() => readSessionWorkingState(activeEvents), [activeEvents]);
  const eventActiveRunId = useMemo(() => findActiveRunId(activeEvents), [activeEvents]);
  const pendingApprovalTool = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      const tool =
        message?.type === ChatMessageType.TOOL
          ? message.tool
          : message?.type === ChatMessageType.TOOL_GROUP
            ? message.tools.findLast((item) => item.approval !== undefined)
            : undefined;
      if (tool?.approval) return tool;
    }
    return undefined;
  }, [messages]);
  const pendingApproval = pendingApprovalTool?.approval;
  const pendingUserInput = useMemo(() => findPendingUserInput(activeEvents), [activeEvents]);
  const pendingInputAgent = pendingUserInput?.executionId
    ? messages.find(
        (message) =>
          message.type === ChatMessageType.SUBAGENT &&
          message.executionId === pendingUserInput.executionId,
      )
    : undefined;
  const pendingInputAgentName =
    pendingInputAgent?.type === ChatMessageType.SUBAGENT ? pendingInputAgent.name : undefined;
  const conversationRef = useRef<HTMLDivElement>(null);
  const [conversationElement, setConversationElement] = useState<HTMLDivElement | null>(null);
  const conversationContentRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<ThreadMessageListHandle>(null);
  const shouldFollowConversationRef = useRef(true);
  const conversationScrollPositionRef = useRef<{
    isAtBottom: boolean;
    scrollTop: number;
    sessionId: string;
  } | null>(null);
  const [activeConversationTurn, setActiveConversationTurn] = useState<{
    sessionId: string;
    turnId: string;
  } | null>(null);
  const [positionedSessionId, setPositionedSessionId] = useState<string | null>(null);
  const [acceptedRun, setAcceptedRun] = useState<{
    runId: string;
    sessionId: string;
  } | null>(null);
  const isPageReady =
    activeView !== ChatPageView.CONVERSATION ||
    searchTarget !== null ||
    positionedSessionId === sessionId;
  const followBottomFrameRef = useRef<number | null>(null);
  const cancelFollowBottomFrame = useCallback(() => {
    if (followBottomFrameRef.current === null) return;
    window.cancelAnimationFrame(followBottomFrameRef.current);
    followBottomFrameRef.current = null;
  }, []);
  const stopFollowingConversation = useCallback(() => {
    shouldFollowConversationRef.current = false;
    cancelFollowBottomFrame();
  }, [cancelFollowBottomFrame]);
  const followConversationToBottom = useCallback(() => {
    if (!shouldFollowConversationRef.current) return;
    const conversation = conversationRef.current;
    if (!conversation) return;
    const distanceFromBottom =
      conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight;
    if (distanceFromBottom > 0) {
      conversation.scrollTop = conversation.scrollHeight;
    }
    const remainingDistance =
      conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight;
    if (remainingDistance <= 1) {
      setPositionedSessionId(sessionId);
    }
  }, [sessionId]);
  const handleConversationRef = useCallback((element: HTMLDivElement | null) => {
    conversationRef.current = element;
    setConversationElement(element);
  }, []);

  useEffect(() => {
    if (activeView !== ChatPageView.CONVERSATION) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".overlay-scrollbars__track") !== null
      ) {
        stopFollowingConversation();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => window.removeEventListener("pointerdown", handlePointerDown, true);
  }, [activeView, stopFollowingConversation]);

  useLayoutEffect(() => {
    if (!isSnapshotReady || activeView !== ChatPageView.CONVERSATION) return;
    const conversation = conversationElement;
    const content = conversationContentRef.current;
    if (!conversation || !content) return;

    let restoreFrameId = 0;
    let observer: ResizeObserver | undefined;
    const savedPosition = conversationScrollPositionRef.current;
    const positionAtEnd = () => {
      if (!shouldFollowConversationRef.current) return;
      followConversationToBottom();
    };

    if (savedPosition?.sessionId === sessionId && !savedPosition.isAtBottom) {
      shouldFollowConversationRef.current = false;
      cancelFollowBottomFrame();
      const restorePosition = () => {
        conversation.scrollTop = savedPosition.scrollTop;
        setPositionedSessionId(sessionId);
      };
      restorePosition();
      restoreFrameId = window.requestAnimationFrame(restorePosition);
    } else {
      shouldFollowConversationRef.current = true;
      followConversationToBottom();
      cancelFollowBottomFrame();
      followBottomFrameRef.current = window.requestAnimationFrame(() => {
        followBottomFrameRef.current = null;
        followConversationToBottom();
      });
    }
    observer = new ResizeObserver(positionAtEnd);
    observer.observe(content);
    return () => {
      observer?.disconnect();
      window.cancelAnimationFrame(restoreFrameId);
      cancelFollowBottomFrame();
    };
  }, [
    activeView,
    cancelFollowBottomFrame,
    conversationElement,
    followConversationToBottom,
    isSnapshotReady,
    sessionId,
  ]);

  useLayoutEffect(() => {
    if (
      activeView === ChatPageView.CONVERSATION &&
      isSnapshotReady &&
      shouldFollowConversationRef.current
    ) {
      followConversationToBottom();
    }
  }, [activeView, followConversationToBottom, isSnapshotReady, messages]);

  const startMutation = useMutation<
    StartSessionRunResult,
    Error,
    { input: RunUserInput; queueAction?: DispatchQueueSubmitAction; sessionId: string },
    { stagedOptimistic: boolean }
  >({
    mutationFn: ({ input, queueAction, sessionId }) =>
      startSessionRun(sessionId, input, queueAction),
    onError: (_error, { input, sessionId }, context) => {
      if (context?.stagedOptimistic) {
        queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (snapshot) =>
          snapshot ? clearOptimisticUserInput(snapshot, input) : snapshot,
        );
      }
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.list() });
    },
    onMutate: ({ input, queueAction, sessionId }) => {
      setAcceptedRun(null);
      if (queueAction === DispatchQueueSubmitAction.APPEND) {
        return { stagedOptimistic: false };
      }
      queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (snapshot) =>
        snapshot ? stageOptimisticUserInput(snapshot, input) : snapshot,
      );
      queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) =>
        sessions?.map((session) =>
          session.id === sessionId ? { ...session, isRunning: true } : session,
        ),
      );
      return { stagedOptimistic: true };
    },
    onSuccess: (accepted, { input, sessionId }, context) => {
      if (accepted.status === SessionRunDispatchStatus.QUEUED) {
        if (context?.stagedOptimistic) {
          queryClient.setQueryData<SessionSnapshot>(
            sessionQueryKeys.detail(sessionId),
            (snapshot) => (snapshot ? clearOptimisticUserInput(snapshot, input) : snapshot),
          );
          queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) =>
            sessions?.map((session) =>
              session.id === sessionId
                ? { ...session, isRunning: false, title: accepted.title }
                : session,
            ),
          );
        }
        void queryClient.invalidateQueries({
          queryKey: dispatchQueueQueryKeys.bySession(sessionId),
        });
        toast("消息已加入待执行队列");
        return;
      }
      if (accepted.status === SessionRunDispatchStatus.DELIVERED) {
        if (accepted.deliveryMode === DispatchDeliveryMode.FOLLOW_UP && context?.stagedOptimistic) {
          queryClient.setQueryData<SessionSnapshot>(
            sessionQueryKeys.detail(sessionId),
            (snapshot) => (snapshot ? clearOptimisticUserInput(snapshot, input) : snapshot),
          );
          void queryClient.invalidateQueries({
            queryKey: sessionQueryKeys.queuedInputs(sessionId, accepted.runId),
          });
        }
        setAcceptedRun({ runId: accepted.runId, sessionId });
        return;
      }
      setAcceptedRun({ runId: accepted.runId, sessionId });
    },
  });
  const approvalPolicyMutation = useMutation({
    mutationFn: (approvalPolicy: ApprovalPolicyValue | null) =>
      updateSessionApprovalPolicy(sessionId, approvalPolicy),
    onError: (error: unknown) => {
      toast.danger(error instanceof Error ? error.message : "更新会话审批档位失败");
    },
    onSuccess: (updatedSession) => {
      queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (current) =>
        current
          ? {
              ...current,
              session: {
                ...current.session,
                approvalPolicy: updatedSession.approvalPolicy,
                updatedAt: updatedSession.updatedAt,
              },
            }
          : current,
      );
      queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (current) =>
        current?.map((item) =>
          item.id === sessionId
            ? {
                ...item,
                approvalPolicy: updatedSession.approvalPolicy,
                updatedAt: updatedSession.updatedAt,
              }
            : item,
        ),
      );
      toast.success("已更新会话审批档位，将在下一次运行时生效");
    },
  });
  const handleUpdateDispatchQueueItem = useCallback(
    async (itemId: string, prompt: string) => {
      await updateDispatchQueueItem(itemId, prompt);
      await queryClient.invalidateQueries({
        queryKey: dispatchQueueQueryKeys.bySession(sessionId),
      });
    },
    [queryClient, sessionId],
  );
  const handleCancelDispatchQueueItem = useCallback(
    async (itemId: string) => {
      await cancelDispatchQueueItem(itemId);
      await queryClient.invalidateQueries({
        queryKey: dispatchQueueQueryKeys.bySession(sessionId),
      });
    },
    [queryClient, sessionId],
  );
  const handleRunDispatchQueueItemNow = useCallback(
    async (itemId: string) => {
      const result = await runDispatchQueueItemNow(itemId);
      await queryClient.invalidateQueries({
        queryKey: dispatchQueueQueryKeys.bySession(sessionId),
      });
      if (result.started && result.runId) {
        setAcceptedRun({ runId: result.runId, sessionId });
      } else {
        toast("当前无法立即执行该消息，原队列未变更");
      }
    },
    [queryClient, sessionId],
  );
  const handleResumeAllDispatchQueue = useCallback(async () => {
    await resumeAllDispatchQueue();
    await queryClient.invalidateQueries({
      queryKey: dispatchQueueQueryKeys.all,
    });
  }, [queryClient]);
  const abortMutation = useMutation({
    mutationFn: (runId: string) => abortSessionRun(sessionId, runId),
  });
  const retryMutation = useMutation({
    mutationFn: ({
      messageEventId,
      prompt,
      sessionId,
    }: {
      messageEventId: string;
      prompt: string;
      sessionId: string;
    }) => retrySessionUserMessage(sessionId, messageEventId, prompt),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.list() });
    },
    onMutate: ({ sessionId }) => {
      setAcceptedRun(null);
      queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) =>
        sessions?.map((session) =>
          session.id === sessionId ? { ...session, isRunning: true } : session,
        ),
      );
    },
    onSuccess: (accepted, { sessionId }) => setAcceptedRun({ runId: accepted.runId, sessionId }),
  });
  const followUpMutation = useMutation({
    mutationFn: ({ input, runId }: { input: RunUserInput; runId: string }) =>
      followUpSessionRun(sessionId, runId, input),
    onSuccess: (_, { runId }) =>
      queryClient.invalidateQueries({
        queryKey: sessionQueryKeys.queuedInputs(sessionId, runId),
      }),
  });
  const steerMutation = useMutation({
    mutationFn: ({ input, runId }: { input: RunUserInput; runId: string }) =>
      steerSessionRun(sessionId, runId, input),
    onError: (_error, { input }) => {
      queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (snapshot) =>
        snapshot ? clearOptimisticUserInput(snapshot, input) : snapshot,
      );
    },
    onMutate: ({ input }) => {
      queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (snapshot) =>
        snapshot ? stageOptimisticUserInput(snapshot, input) : snapshot,
      );
    },
  });
  const updateQueuedInputMutation = useMutation({
    mutationFn: ({
      prompt,
      queuedInputId,
      runId,
    }: {
      prompt: string;
      queuedInputId: string;
      runId: string;
    }) => updateQueuedSessionRunInput(sessionId, runId, queuedInputId, prompt),
    onSuccess: (updated, { runId }) => {
      queryClient.setQueryData<readonly QueuedRunInput[]>(
        sessionQueryKeys.queuedInputs(sessionId, runId),
        (items) => items?.map((item) => (item.id === updated.id ? updated : item)),
      );
    },
  });
  const removeQueuedInputMutation = useMutation({
    mutationFn: ({ queuedInputId, runId }: { queuedInputId: string; runId: string }) =>
      removeQueuedSessionRunInput(sessionId, runId, queuedInputId),
    onSuccess: (_, { queuedInputId, runId }) => {
      queryClient.setQueryData<readonly QueuedRunInput[]>(
        sessionQueryKeys.queuedInputs(sessionId, runId),
        (items) => items?.filter((item) => item.id !== queuedInputId),
      );
    },
  });
  const steerQueuedInputMutation = useMutation({
    mutationFn: ({ queuedInputId, runId }: { queuedInputId: string; runId: string }) =>
      steerQueuedSessionRunInput(sessionId, runId, queuedInputId),
    onSuccess: (_, { queuedInputId, runId }) => {
      queryClient.setQueryData<readonly QueuedRunInput[]>(
        sessionQueryKeys.queuedInputs(sessionId, runId),
        (items) => items?.filter((item) => item.id !== queuedInputId),
      );
    },
  });
  const cacheSession = (session: Session) => {
    queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.detail(sessionId), (current) =>
      current ? { ...current, session } : current,
    );
    queryClient.setQueryData<SessionSnapshot>(sessionQueryKeys.trace(sessionId), (current) =>
      current ? { ...current, session } : current,
    );
    queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) =>
      sessions?.map((item) =>
        item.id === session.id
          ? {
              ...session,
              ...(item.isRunning === undefined ? {} : { isRunning: item.isRunning }),
            }
          : item,
      ),
    );
  };
  const modelMutation = useMutation({
    mutationFn: ({
      modelId,
      providerId,
      thinkingLevel,
    }: {
      modelId: string;
      providerId: string;
      thinkingLevel: ThinkingLevel;
    }) => updateSessionModel(sessionId, providerId, modelId, thinkingLevel),
    onSuccess: cacheSession,
  });
  const approvalMutation = useMutation({
    mutationFn: ({
      approvalId,
      decision,
      runId,
    }: {
      approvalId: string;
      decision: ApprovalResponseDecision;
      runId: string;
    }) => resolveToolApproval(sessionId, runId, approvalId, decision),
  });
  const inputMutation = useMutation({
    mutationFn: ({
      inputId,
      runId,
      submission,
    }: {
      inputId: string;
      runId: string;
      submission: UserInputSubmission;
    }) => resolveUserInput(sessionId, runId, inputId, submission),
  });

  const acceptedRunId = acceptedRun?.sessionId === sessionId ? acceptedRun.runId : null;
  const isAcceptedRunFinished = useMemo(
    () =>
      acceptedRunId !== null &&
      events.some(
        (event) =>
          event.runId === acceptedRunId &&
          (event.type === HarnessEventType.RUN_ABORTED ||
            event.type === HarnessEventType.RUN_COMPLETED ||
            event.type === HarnessEventType.RUN_FAILED),
      ),
    [acceptedRunId, events],
  );
  const acceptedRunIdWhileStarting = isAcceptedRunFinished ? null : acceptedRunId;
  const activeRunId = eventActiveRunId ?? acceptedRunIdWhileStarting;
  const queuedInputsQuery = useQuery({
    ...queuedSessionRunInputsQueryOptions(sessionId, activeRunId ?? "inactive"),
    enabled: activeRunId !== null,
  });
  const status =
    (startMutation.isPending && startMutation.variables.sessionId === sessionId) ||
    (retryMutation.isPending && retryMutation.variables.sessionId === sessionId) ||
    (activeRunId && eventActiveRunId === null) ||
    (snapshot?.optimisticUserInputs?.length && eventActiveRunId === null)
      ? "submitted"
      : eventActiveRunId === null
        ? "ready"
        : "streaming";
  const isSessionRunning = status !== "ready";
  const composerActions = useMemo<
    Pick<
      ChatComposerProps,
      | "onModelChange"
      | "onStopRun"
      | "onRemoveQueuedInput"
      | "onSteerQueuedInput"
      | "onSubmitMessage"
      | "onUpdateQueuedInput"
    >
  >(
    () => ({
      onModelChange: (selection) => modelMutation.mutateAsync(selection).then(() => undefined),
      onStopRun: () =>
        activeRunId
          ? abortMutation.mutateAsync(activeRunId)
          : Promise.reject(new Error("活动 Run 不存在")),
      onRemoveQueuedInput: (queuedInputId) =>
        activeRunId
          ? removeQueuedInputMutation.mutateAsync({
              queuedInputId,
              runId: activeRunId,
            })
          : Promise.reject(new Error("活动 Run 不存在")),
      onSteerQueuedInput: (queuedInputId) =>
        activeRunId
          ? steerQueuedInputMutation.mutateAsync({
              queuedInputId,
              runId: activeRunId,
            })
          : Promise.reject(new Error("活动 Run 不存在")),
      onSubmitMessage: ({ busySubmitBehavior, queueAction, ...input }) => {
        if (!activeRunId) {
          return startMutation
            .mutateAsync({
              input,
              ...(queueAction === undefined ? {} : { queueAction }),
              sessionId,
            })
            .then(() => undefined);
        }
        return busySubmitBehavior === BusySubmitBehavior.STEER
          ? steerMutation.mutateAsync({ input, runId: activeRunId })
          : followUpMutation.mutateAsync({ input, runId: activeRunId }).then(() => undefined);
      },
      onUpdateQueuedInput: (queuedInputId, prompt) =>
        activeRunId
          ? updateQueuedInputMutation
              .mutateAsync({ prompt, queuedInputId, runId: activeRunId })
              .then(() => undefined)
          : Promise.reject(new Error("活动 Run 不存在")),
    }),
    [
      activeRunId,
      abortMutation.mutateAsync,
      followUpMutation.mutateAsync,
      modelMutation.mutateAsync,
      removeQueuedInputMutation.mutateAsync,
      sessionId,
      startMutation.mutateAsync,
      steerMutation.mutateAsync,
      steerQueuedInputMutation.mutateAsync,
      updateQueuedInputMutation.mutateAsync,
    ],
  );

  const handleSendInteractivePrompt = useCallback(
    (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return Promise.resolve();
      const input: RunUserInput = {
        attachments: [],
        prompt: trimmed,
        references: [],
      };
      if (!activeRunId) {
        return startMutation.mutateAsync({ input, sessionId }).then(() => undefined);
      }
      return followUpMutation.mutateAsync({ input, runId: activeRunId }).then(() => undefined);
    },
    [activeRunId, followUpMutation.mutateAsync, sessionId, startMutation.mutateAsync],
  );

  const handleRetryUserMessage = useCallback(
    (messageEventId: string, prompt: string) =>
      retryMutation
        .mutateAsync({
          messageEventId,
          prompt,
          sessionId,
        })
        .then(() => undefined),
    [retryMutation.mutateAsync, sessionId],
  );

  useEffect(() => {
    if (!isSnapshotReady) return;
    queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) =>
      sessions?.map((session) =>
        session.id === sessionId && session.isRunning !== isSessionRunning
          ? { ...session, isRunning: isSessionRunning }
          : session,
      ),
    );
  }, [isSessionRunning, isSnapshotReady, queryClient, sessionId]);

  const router = useRouter();
  const { fork: forkCurrentSession, isForking } = useForkSession(sessionId);
  const forkableEvents = useMemo(() => collectForkableEvents(events), [events]);
  const lastTerminalRunEventSeq = useMemo(() => {
    try {
      const activeEvents = selectActiveSessionEvents(events);
      for (let index = activeEvents.length - 1; index >= 0; index -= 1) {
        const event = activeEvents[index];
        if (
          event &&
          (event.type === HarnessEventType.RUN_COMPLETED ||
            event.type === HarnessEventType.RUN_FAILED ||
            event.type === HarnessEventType.RUN_ABORTED)
        ) {
          return event.seq;
        }
      }
      return null;
    } catch {
      return null;
    }
  }, [events]);
  const canForkWholeSession =
    !isSessionRunning &&
    lastTerminalRunEventSeq !== null &&
    forkableEvents.get(lastTerminalRunEventSeq)?.includeTargetEvent === true;
  const handleForkAtEvent = useCallback(
    async (upToEventSeq: number, includeTargetEvent: boolean) => {
      await forkCurrentSession({ includeTargetEvent, upToEventSeq });
    },
    [forkCurrentSession],
  );

  if (snapshotQuery.isPending) {
    return <ChatPageSkeleton />;
  }

  if (snapshotQuery.isError && !snapshot) throw snapshotQuery.error;
  if (!snapshot) return null;

  const { forkedFromSessionId, forkedFromSessionTitle } = snapshot.session;

  return (
    <>
      <ChatNavbarActions>
        {linkedBoardTask ? (
          <Tooltip delay={0}>
            <Button
              aria-label={`查看所属任务：${linkedBoardTask.title}`}
              className="max-w-52"
              size="sm"
              variant="tertiary"
              onPress={() => {
                void router.navigate({
                  search: { taskId: linkedBoardTask.id, view: BoardViewMode.CHAT },
                  to: "/board",
                });
              }}
            >
              <FolderFlows aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="truncate">{linkedBoardTask.title}</span>
              <Chip
                className="h-4 min-h-4 shrink-0 px-1.5 text-[10px]"
                color={
                  linkedBoardTask.status === BoardTaskStatus.WAITING
                    ? "warning"
                    : linkedBoardTask.status === BoardTaskStatus.CONFIRMATION
                      ? "accent"
                      : linkedBoardTask.status === BoardTaskStatus.COMPLETED
                        ? "success"
                        : "default"
                }
                size="sm"
                variant="soft"
              >
                {BOARD_TASK_STATUS_LABELS[linkedBoardTask.status]}
              </Chip>
            </Button>
            <Tooltip.Content placement="bottom">
              跳转到任务中心查看「{linkedBoardTask.title}」
            </Tooltip.Content>
          </Tooltip>
        ) : null}
        {forkedFromSessionId ? (
          forkedFromSessionTitle ? (
            <Tooltip delay={0}>
              <Button
                aria-label={`返回父会话：${forkedFromSessionTitle}`}
                size="sm"
                variant="tertiary"
                onPress={() => {
                  void router.navigate({
                    params: { chatId: forkedFromSessionId },
                    to: "/$chatId",
                  });
                }}
              >
                <CodeFork aria-hidden className="size-3.5 shrink-0" />
                <span className="hidden sm:inline">返回父会话</span>
              </Button>
            </Tooltip>
          ) : (
            <Chip className="hidden max-w-44 sm:inline-flex" size="sm" variant="soft">
              <CodeFork aria-hidden className="size-3 shrink-0" />
              <span className="truncate">父会话已删除</span>
            </Chip>
          )
        ) : null}
        {events.length > 0 ? (
          <Tooltip delay={0}>
            <Button
              aria-label="分叉试运行"
              isDisabled={!canForkWholeSession || isForking}
              isPending={isForking}
              size="sm"
              variant="tertiary"
              onPress={() => {
                void forkCurrentSession();
              }}
            >
              <CodeFork aria-hidden className="size-3.5" />
              <span className="hidden sm:inline">分叉试运行</span>
            </Button>
            <Tooltip.Content placement="bottom">
              {canForkWholeSession
                ? "复制当前对话上下文到新会话试运行（不回滚本地文件）"
                : "等待当前回复完成后可整段分叉，或从上方已完成历史消息节点分叉"}
            </Tooltip.Content>
          </Tooltip>
        ) : null}
        <SessionApprovalPolicyMenu
          globalPolicy={appSettingsQuery.data?.approvalPolicy ?? ApprovalPolicy.REQUEST_APPROVAL}
          isDisabled={approvalPolicyMutation.isPending}
          value={snapshot.session.approvalPolicy}
          onChange={(policy) => approvalPolicyMutation.mutate(policy)}
        />
        <CommandTasksPopover commands={snapshot.commands} />
      </ChatNavbarActions>
      <div className="session-scrollbars relative h-[calc(100svh-var(--chat-navbar-height,64px))] overflow-hidden">
        <div aria-hidden={!isPageReady} className="flex h-full flex-col" inert={!isPageReady}>
          <div className="@container/conversation relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="h-full"
                exit={{ opacity: 0, y: -4 }}
                initial={{ opacity: 0, y: 4 }}
                key={activeView}
                transition={transition}
              >
                {activeView === ChatPageView.CONVERSATION ? (
                  <ChatConversation
                    ref={handleConversationRef}
                    className="session-scrollbar h-full min-h-0"
                    style={{ overflowAnchor: "none" }}
                    initial="instant"
                    resize="instant"
                    onPointerDown={(event) => {
                      if (event.target === event.currentTarget) stopFollowingConversation();
                    }}
                    onScroll={(event) => {
                      const conversation = event.currentTarget;
                      const distanceFromBottom =
                        conversation.scrollHeight -
                        conversation.scrollTop -
                        conversation.clientHeight;
                      conversationScrollPositionRef.current = {
                        isAtBottom: distanceFromBottom <= CHAT_AUTO_SCROLL_THRESHOLD_PX,
                        scrollTop: conversation.scrollTop,
                        sessionId,
                      };
                      const turnId =
                        distanceFromBottom <= 1
                          ? lastConversationTurnId
                          : messageListRef.current?.getTurnIdAtOffset(
                              conversation.scrollTop + conversation.clientHeight * 0.25,
                            );
                      if (turnId) {
                        setActiveConversationTurn((current) =>
                          current?.sessionId === sessionId && current.turnId === turnId
                            ? current
                            : { sessionId, turnId },
                        );
                      }
                      const isNearBottom = distanceFromBottom <= CHAT_AUTO_SCROLL_THRESHOLD_PX;
                      // 仅在用户滚回底部时恢复跟随；不根据 scrollTop 差值在 onScroll 中误关跟随，
                      // 避免工具调用与内容增高引发的程序化滚动打断自动跟随。
                      if (isNearBottom) {
                        shouldFollowConversationRef.current = true;
                      }
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "ArrowUp" ||
                        event.key === "PageUp" ||
                        event.key === "Home"
                      ) {
                        stopFollowingConversation();
                      }
                    }}
                    onTouchMove={stopFollowingConversation}
                    onWheel={(event) => {
                      if (event.deltaY < 0) stopFollowingConversation();
                    }}
                  >
                    <div ref={conversationContentRef} className="mx-auto flex w-full flex-col">
                      <ThreadMessageList
                        ref={messageListRef}
                        forkableEvents={forkableEvents}
                        isForking={isForking}
                        messages={messages}
                        onBeforeMessageEdit={stopFollowingConversation}
                        onBeforeTurnNavigate={stopFollowingConversation}
                        onForkAtEvent={handleForkAtEvent}
                        onSearchTargetComplete={clearSearchTarget}
                        onSendPrompt={handleSendInteractivePrompt}
                        scrollContainerRef={conversationRef}
                        scrollEndThreshold={CHAT_AUTO_SCROLL_THRESHOLD_PX}
                        workspaceId={snapshot.session.workspaceId}
                        workspaceRoot={snapshot.session.workspaceRoot}
                        {...(isSessionRunning
                          ? {}
                          : { onRetryUserMessage: handleRetryUserMessage })}
                        {...(searchTarget ? { searchTarget } : {})}
                      />
                    </div>
                    <ChatConversation.ScrollButton aria-label="滚动到底部" />
                    <ChatConversation.ScrollAnchor />
                  </ChatConversation>
                ) : activeView === ChatPageView.TRACE ? (
                  <ChatTraceView
                    isForking={isForking}
                    sessionId={sessionId}
                    onForkAtEvent={handleForkAtEvent}
                  />
                ) : (
                  <WorkspaceFilesView workspaceId={snapshot.session.workspaceId} />
                )}
              </motion.div>
            </AnimatePresence>
            {activeView === ChatPageView.CONVERSATION ? (
              <ConversationTurnToc
                activeTurnId={
                  activeConversationTurn?.sessionId === sessionId
                    ? activeConversationTurn.turnId
                    : null
                }
                messageListRef={messageListRef}
                messages={messages}
              />
            ) : null}
          </div>

          <div className="relative z-10 shrink-0 bg-background px-4 pb-2">
            {activeView === ChatPageView.CONVERSATION ? (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-full h-16 bg-linear-to-b from-transparent to-background"
              />
            ) : null}
            <div className="mx-auto w-full max-w-[714px]">
              <WorkingStatePanel
                plan={workingState.plan}
                todoRevision={workingState.todoRevision}
                todos={workingState.todos}
              />
              {dispatchQueueQuery.data?.items.length ? (
                <DispatchQueueList
                  isSessionRunning={isSessionRunning}
                  items={dispatchQueueQuery.data.items}
                  pausedRestartCount={dispatchQueueQuery.data.pausedRestartCount}
                  queuePaused={dispatchQueueQuery.data.queuePaused}
                  variant="composer"
                  onCancel={handleCancelDispatchQueueItem}
                  onResumeAll={handleResumeAllDispatchQueue}
                  onRunNow={handleRunDispatchQueueItemNow}
                  onUpdate={handleUpdateDispatchQueueItem}
                />
              ) : null}
              <div className="relative z-10">
                <div inert={pendingApproval !== undefined || pendingUserInput !== null}>
                  <ChatComposer
                    className="w-full"
                    conversationId={snapshot.session.id}
                    events={events}
                    hasPendingDispatchQueue={(dispatchQueueQuery.data?.items.length ?? 0) > 0}
                    modelId={snapshot.session.modelId}
                    providerId={snapshot.session.providerId}
                    queuedInputs={queuedInputsQuery.data ?? EMPTY_QUEUED_INPUTS}
                    status={status}
                    thinkingLevel={snapshot.session.thinkingLevel}
                    usage={usage}
                    workspaceId={snapshot.session.workspaceId}
                    {...composerActions}
                  />
                </div>
                <AnimatePresence initial={false}>
                  {pendingUserInput && activeRunId ? (
                    <motion.div
                      animate={{ opacity: 1, y: 0 }}
                      className="absolute inset-x-0 bottom-0 z-20"
                      exit={{ opacity: 0, y: 4 }}
                      initial={{ opacity: 0, y: 4 }}
                      transition={transition}
                    >
                      <UserInputCard
                        key={pendingUserInput.inputId}
                        {...(pendingInputAgentName === undefined
                          ? {}
                          : { agentName: pendingInputAgentName })}
                        request={pendingUserInput}
                        onCancel={() =>
                          pendingUserInput.executionId
                            ? abortSubAgent(sessionId, pendingUserInput.executionId)
                            : abortMutation.mutateAsync(activeRunId)
                        }
                        onResolve={(submission) =>
                          inputMutation.mutateAsync({
                            inputId: pendingUserInput.inputId,
                            runId: activeRunId,
                            submission,
                          })
                        }
                      />
                    </motion.div>
                  ) : pendingApproval && pendingApprovalTool ? (
                    <motion.div
                      animate={{ opacity: 1, y: 0 }}
                      className="absolute inset-x-0 bottom-0 z-20 min-h-full"
                      exit={{ opacity: 0, y: 4 }}
                      initial={{ opacity: 0, y: 4 }}
                      transition={transition}
                    >
                      <ToolApprovalCard
                        key={pendingApproval.approvalId}
                        approval={pendingApproval}
                        toolName={pendingApprovalTool.toolName}
                        onResolve={(approval, decision) =>
                          approvalMutation.mutateAsync({
                            approvalId: approval.approvalId,
                            decision,
                            runId: approval.runId,
                          })
                        }
                      />
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>
        {isPageReady ? null : (
          <div className="absolute inset-0 z-30 bg-background">
            <ChatPageSkeleton />
          </div>
        )}
      </div>
    </>
  );
}
