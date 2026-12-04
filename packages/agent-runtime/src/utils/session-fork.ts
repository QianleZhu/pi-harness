import { isPlainObject } from "es-toolkit";
import {
  type ContextCheckpointRestoredData,
  type HarnessEvent,
  HarnessEventType,
  isCommandProcessSnapshot,
  isContextCheckpointRestoredData,
  isContextCompactedData,
  isInputExpiredData,
  isInputRequestedData,
  isInputResolvedData,
  isSubAgentStartedData,
  isSubAgentTerminalData,
  type RunId,
  type SessionId,
  selectActiveSessionEvents,
} from "../harness-event.js";
import {
  isHarnessUserMessage,
  type RunInputContextReference,
  type RunMode,
} from "../user-input.js";
import { isInternalAgentMessage } from "./agent-message.js";

export const SessionForkErrorCode = {
  EMPTY_SESSION: "SESSION_FORK_EMPTY_SESSION",
  RUN_NOT_COMPLETED: "SESSION_FORK_RUN_NOT_COMPLETED",
  TARGET_NOT_FOUND: "SESSION_FORK_TARGET_NOT_FOUND",
  TARGET_UNSAFE: "SESSION_FORK_TARGET_UNSAFE",
} as const;

export type SessionForkErrorCode = (typeof SessionForkErrorCode)[keyof typeof SessionForkErrorCode];

export class SessionForkError extends Error {
  public constructor(
    public readonly code: SessionForkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SessionForkError";
  }
}

export interface BuildForkedSessionEventsOptions {
  newSessionId: SessionId;
  upToEventSeq?: number;
  includeTargetEvent?: boolean;
  createEventId?: () => string;
}

export interface ForkedSessionPrefill {
  prompt: string;
  references: readonly RunInputContextReference[];
  mode?: RunMode;
  hadAttachments: boolean;
}

export interface BuildForkedSessionEventsResult {
  events: readonly HarnessEvent[];
  includedRunIds: readonly RunId[];
  effectiveSourceEventSeq: number;
  prefill?: ForkedSessionPrefill;
}

export interface ForkableEventDescriptor {
  includeTargetEvent: boolean;
}

const TRANSIENT_EVENT_TYPES = new Set<HarnessEventType>([
  HarnessEventType.MESSAGE_DELTA,
  HarnessEventType.TOOL_UPDATED,
  HarnessEventType.SUBAGENT_MESSAGE_DELTA,
  HarnessEventType.SUBAGENT_TOOL_UPDATED,
  HarnessEventType.COMMAND_UPDATED,
]);

const TERMINAL_RUN_EVENT_TYPES = new Set<HarnessEventType>([
  HarnessEventType.RUN_COMPLETED,
  HarnessEventType.RUN_FAILED,
  HarnessEventType.RUN_ABORTED,
]);

const TERMINAL_SUBAGENT_EVENT_TYPES = new Set<HarnessEventType>([
  HarnessEventType.SUBAGENT_COMPLETED,
  HarnessEventType.SUBAGENT_FAILED,
  HarnessEventType.SUBAGENT_ABORTED,
]);

function isUserMessageData(value: unknown): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    value.role === "user" &&
    (typeof value.content === "string" || Array.isArray(value.content))
  );
}

function isAssistantMessageData(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && value.role === "assistant" && Array.isArray(value.content);
}

function isToolResultMessageData(value: unknown): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    value.role === "toolResult" &&
    typeof value.toolCallId === "string" &&
    value.toolCallId.length > 0
  );
}

function extractAssistantToolCallIds(value: unknown): string[] {
  if (!isAssistantMessageData(value) || !Array.isArray(value.content)) return [];
  const ids: string[] = [];
  for (const part of value.content) {
    if (
      isPlainObject(part) &&
      part.type === "toolCall" &&
      typeof part.id === "string" &&
      part.id.length > 0
    ) {
      ids.push(part.id);
    }
  }
  return ids;
}

function extractPlainUserText(value: Record<string, unknown>): string {
  if (typeof value.content === "string") return value.content;
  if (!Array.isArray(value.content)) return "";
  return value.content
    .flatMap((part) =>
      isPlainObject(part) && part.type === "text" && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n");
}

function extractPrefillFromUserMessage(value: unknown): ForkedSessionPrefill {
  if (isHarnessUserMessage(value)) {
    return {
      hadAttachments: (value.attachments?.length ?? 0) > 0,
      ...(value.mode === undefined ? {} : { mode: value.mode }),
      prompt: value.displayText,
      references: (value.contextReferences ?? []).map((reference) => ({
        kind: reference.kind,
        path: reference.path,
      })),
    };
  }
  if (isUserMessageData(value)) {
    return {
      hadAttachments: false,
      prompt: extractPlainUserText(value),
      references: [],
    };
  }
  throw new SessionForkError(
    SessionForkErrorCode.TARGET_UNSAFE,
    "仅支持从用户消息发起改词重发分叉",
  );
}

function cloneEventData<T>(value: T): T {
  return structuredClone(value);
}

function defaultCreateEventId(): string {
  return globalThis.crypto.randomUUID();
}

function indexRuns(events: readonly HarnessEvent[]): {
  runStartIndexById: Map<RunId, number>;
  runTerminalIndexById: Map<RunId, number>;
} {
  const runStartIndexById = new Map<RunId, number>();
  const runTerminalIndexById = new Map<RunId, number>();
  for (const [index, event] of events.entries()) {
    if (!event.runId) continue;
    if (event.type === HarnessEventType.RUN_STARTED && !runStartIndexById.has(event.runId)) {
      runStartIndexById.set(event.runId, index);
    } else if (TERMINAL_RUN_EVENT_TYPES.has(event.type)) {
      runTerminalIndexById.set(event.runId, index);
    }
  }
  return { runStartIndexById, runTerminalIndexById };
}

function hasCompletedAssistantInRunBefore(
  events: readonly HarnessEvent[],
  runId: RunId,
  endIndexExclusive: number,
): boolean {
  for (let index = 0; index < endIndexExclusive; index += 1) {
    const event = events[index];
    if (
      event?.runId === runId &&
      event.type === HarnessEventType.MESSAGE_COMPLETED &&
      isAssistantMessageData(event.data)
    ) {
      return true;
    }
  }
  return false;
}

function findUserTurnCutIndex(
  events: readonly HarnessEvent[],
  targetIndex: number,
  runStartIndexById: ReadonlyMap<RunId, number>,
): number {
  const target = events[targetIndex];
  if (!target) return targetIndex;

  // 若该用户消息是该 Run 的首条用户消息（之前没有已完成的助手回复），连同 run.started 与前置事件一并裁掉。
  if (
    target.runId !== undefined &&
    !hasCompletedAssistantInRunBefore(events, target.runId, targetIndex)
  ) {
    const runStartIndex = runStartIndexById.get(target.runId);
    if (runStartIndex !== undefined && runStartIndex <= targetIndex) {
      return runStartIndex;
    }
  }

  // 否则（例如同 Run 内插话 / follow-up），回退覆盖紧邻该用户消息的 message.started 及空转的 turn.started。
  let cutIndex = targetIndex;
  while (cutIndex > 0) {
    const previous = events[cutIndex - 1];
    if (
      previous &&
      previous.runId === target.runId &&
      previous.type === HarnessEventType.MESSAGE_STARTED &&
      isUserMessageData(previous.data)
    ) {
      cutIndex -= 1;
      continue;
    }
    if (
      previous &&
      previous.runId === target.runId &&
      previous.type === HarnessEventType.TURN_STARTED
    ) {
      cutIndex -= 1;
      break;
    }
    break;
  }
  return cutIndex;
}

function isSubAgentEvent(event: HarnessEvent): boolean {
  return (
    event.type.startsWith("subagent.") ||
    (isPlainObject(event.data) && typeof event.data.executionId === "string")
  );
}

function readToolCallId(value: unknown): string | undefined {
  return isPlainObject(value) && typeof value.toolCallId === "string" && value.toolCallId.length > 0
    ? value.toolCallId
    : undefined;
}

function findToolCompletionCutIndex(events: readonly HarnessEvent[], targetIndex: number): number {
  const target = events[targetIndex];
  if (!target) return targetIndex;
  const toolCallId = readToolCallId(target.data);
  if (!toolCallId || target.runId === undefined) return targetIndex;

  for (let index = targetIndex + 1; index < events.length; index += 1) {
    const event = events[index];
    if (!event || event.runId !== target.runId) continue;
    if (TERMINAL_RUN_EVENT_TYPES.has(event.type)) break;
    if (event.type !== HarnessEventType.MESSAGE_COMPLETED) continue;
    if (isToolResultMessageData(event.data) && event.data.toolCallId === toolCallId) {
      return index;
    }
    if (isAssistantMessageData(event.data) || isUserMessageData(event.data)) {
      break;
    }
  }
  return targetIndex;
}

function hasAnyCompletedMessageBetween(
  events: readonly HarnessEvent[],
  runId: RunId,
  startExclusive: number,
  endExclusive: number,
): boolean {
  for (let index = startExclusive + 1; index < endExclusive; index += 1) {
    const event = events[index];
    if (event?.runId === runId && event.type === HarnessEventType.MESSAGE_COMPLETED) {
      return true;
    }
  }
  return false;
}

function isErrorOrAbortedAssistant(value: unknown): boolean {
  return (
    isAssistantMessageData(value) &&
    (value.stopReason === "error" || value.stopReason === "aborted")
  );
}

interface MessageSequenceState {
  hasProtocolViolation: boolean;
  pendingToolCallIds: Set<string>;
  seenToolResultIds: Set<string>;
}

function createMessageSequenceState(): MessageSequenceState {
  return {
    hasProtocolViolation: false,
    pendingToolCallIds: new Set<string>(),
    seenToolResultIds: new Set<string>(),
  };
}

/**
 * 与 pi-ai transformMessages 保持一致的最小协议状态机（仅拦截会导致 AI API 400 拒收的坏账）：
 * 1. stopReason 为 error/aborted 的 assistant 会被 pi-ai 跳过，且 pi-ai 会先为此前未闭合的 toolCall 补合成结果；
 * 2. 新的 user 或有效 assistant 到达时，pi-ai 会自动为前序未闭合 toolCall 补合成 toolResult，因此不视为协议坏账；
 * 3. 只有孤儿 toolResult（找不到前序有效 assistant 对应 toolCallId）或同一 toolCallId 的重复 toolResult
 *    会被 pi-ai 原样透传并触发主流模型 API 400 拒绝，必须阻止分叉。
 */
function advanceMessageSequenceState(state: MessageSequenceState, data: unknown): void {
  if (state.hasProtocolViolation) return;

  if (isAssistantMessageData(data)) {
    state.pendingToolCallIds.clear();
    state.seenToolResultIds.clear();
    if (isErrorOrAbortedAssistant(data)) {
      return;
    }
    const toolCallIds = extractAssistantToolCallIds(data);
    for (const toolCallId of toolCallIds) {
      state.pendingToolCallIds.add(toolCallId);
    }
    return;
  }

  if (isToolResultMessageData(data)) {
    const toolCallId = String(data.toolCallId);
    if (!state.pendingToolCallIds.has(toolCallId) || state.seenToolResultIds.has(toolCallId)) {
      state.hasProtocolViolation = true;
      return;
    }
    state.pendingToolCallIds.delete(toolCallId);
    state.seenToolResultIds.add(toolCallId);
    return;
  }

  if (isUserMessageData(data)) {
    state.pendingToolCallIds.clear();
    state.seenToolResultIds.clear();
  }
}

function assertValidForkSlice(events: readonly HarnessEvent[]): void {
  const messageState = createMessageSequenceState();
  const openSubAgentIds = new Set<string>();

  for (const event of events) {
    if (event.type === HarnessEventType.MESSAGE_COMPLETED) {
      advanceMessageSequenceState(messageState, event.data);
    } else if (
      event.type === HarnessEventType.SUBAGENT_STARTED &&
      isSubAgentStartedData(event.data)
    ) {
      openSubAgentIds.add(event.data.executionId);
    } else if (
      TERMINAL_SUBAGENT_EVENT_TYPES.has(event.type) &&
      isSubAgentTerminalData(event.data)
    ) {
      openSubAgentIds.delete(event.data.executionId);
    }
  }

  if (messageState.hasProtocolViolation) {
    throw new SessionForkError(
      SessionForkErrorCode.TARGET_UNSAFE,
      "分叉前缀存在孤儿或重复的工具结果，会导致模型 API 拒绝请求",
    );
  }
  if (openSubAgentIds.size > 0) {
    throw new SessionForkError(
      SessionForkErrorCode.TARGET_UNSAFE,
      "分叉截断位置存在未结束的子代理执行，请选择已结束的 Run",
    );
  }
}

function stripUnpairedRuntimeEvents(events: readonly HarnessEvent[]): HarnessEvent[] {
  const exitedCommandIds = new Set<string>();
  const resolvedApprovalIds = new Set<string>();
  const resolvedInputIds = new Set<string>();
  const completedMessageIndicesByRunAndRole = new Map<string, number[]>();

  for (const [index, event] of events.entries()) {
    if (event.type === HarnessEventType.COMMAND_EXITED && isCommandProcessSnapshot(event.data)) {
      exitedCommandIds.add(event.data.processId);
    } else if (
      event.type === HarnessEventType.APPROVAL_RESOLVED &&
      isPlainObject(event.data) &&
      typeof event.data.approvalId === "string"
    ) {
      resolvedApprovalIds.add(event.data.approvalId);
    } else if (
      (event.type === HarnessEventType.INPUT_RESOLVED && isInputResolvedData(event.data)) ||
      (event.type === HarnessEventType.INPUT_EXPIRED && isInputExpiredData(event.data))
    ) {
      resolvedInputIds.add(event.data.inputId);
    } else if (
      event.type === HarnessEventType.MESSAGE_COMPLETED &&
      isPlainObject(event.data) &&
      typeof event.data.role === "string"
    ) {
      const key = `${event.runId ?? ""}::${event.data.role}`;
      const list = completedMessageIndicesByRunAndRole.get(key) ?? [];
      list.push(index);
      completedMessageIndicesByRunAndRole.set(key, list);
    }
  }

  // 计算每条 RUN_AWAITING_INPUT 之后同 run 是否存在对应的 RUN_RESUMED。
  const resumedRunAwaitingIndices = new Set<number>();
  const pendingAwaitingByRun = new Map<string, number[]>();
  for (const [index, event] of events.entries()) {
    if (!event.runId) continue;
    if (event.type === HarnessEventType.RUN_AWAITING_INPUT) {
      const list = pendingAwaitingByRun.get(event.runId) ?? [];
      list.push(index);
      pendingAwaitingByRun.set(event.runId, list);
    } else if (event.type === HarnessEventType.RUN_RESUMED) {
      const list = pendingAwaitingByRun.get(event.runId);
      if (list) {
        for (const awaitingIndex of list) resumedRunAwaitingIndices.add(awaitingIndex);
        pendingAwaitingByRun.delete(event.runId);
      }
    }
  }

  const kept: HarnessEvent[] = [];
  for (const [index, event] of events.entries()) {
    if (
      event.type === HarnessEventType.COMMAND_STARTED &&
      isCommandProcessSnapshot(event.data) &&
      !exitedCommandIds.has(event.data.processId)
    ) {
      continue;
    }
    if (
      event.type === HarnessEventType.APPROVAL_REQUESTED &&
      isPlainObject(event.data) &&
      typeof event.data.approvalId === "string" &&
      !resolvedApprovalIds.has(event.data.approvalId)
    ) {
      continue;
    }
    if (
      event.type === HarnessEventType.INPUT_REQUESTED &&
      isInputRequestedData(event.data) &&
      !resolvedInputIds.has(event.data.inputId)
    ) {
      continue;
    }
    if (
      event.type === HarnessEventType.RUN_AWAITING_INPUT &&
      !resumedRunAwaitingIndices.has(index)
    ) {
      continue;
    }
    if (
      event.type === HarnessEventType.MESSAGE_STARTED &&
      isPlainObject(event.data) &&
      typeof event.data.role === "string"
    ) {
      const key = `${event.runId ?? ""}::${event.data.role}`;
      const completedIndices = completedMessageIndicesByRunAndRole.get(key);
      const hasSubsequentCompleted =
        completedIndices?.some((completedIndex) => completedIndex > index) ?? false;
      if (!hasSubsequentCompleted) {
        continue;
      }
    }
    kept.push(event);
  }

  return kept;
}

function buildCanonicalInheritedEvent(
  event: HarnessEvent,
  newSessionId: SessionId,
  newSeq: number,
  data: unknown,
  createEventId: () => string,
): HarnessEvent {
  // 保持与 SessionEventStore 尾部正则兼容的固定键序：
  // data -> id -> inherited -> runId? -> seq -> sessionId -> timestamp -> type
  return {
    data,
    id: createEventId(),
    inherited: true,
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    seq: newSeq,
    sessionId: newSessionId,
    timestamp: event.timestamp,
    type: event.type,
  };
}

function flattenActiveBranchEvents(sourceEvents: readonly HarnessEvent[]): HarnessEvent[] {
  const persistedSource = sourceEvents.filter((event) => !TRANSIENT_EVENT_TYPES.has(event.type));
  const activeEvents = selectActiveSessionEvents(persistedSource);
  const linearEvents: HarnessEvent[] = [];
  const openRunIds = new Set<RunId>();

  for (const event of activeEvents) {
    if (event.type === HarnessEventType.MESSAGE_BRANCH_STARTED) {
      // selectActiveSessionEvents 从 user MESSAGE_COMPLETED 处截断，可能把该 Run 的
      // run.started / run.tools_loaded / message.started 残留在前段；此处统一收口。
      for (const openRunId of openRunIds) {
        const hasCompletedMessage = linearEvents.some(
          (item) => item.runId === openRunId && item.type === HarnessEventType.MESSAGE_COMPLETED,
        );
        if (!hasCompletedMessage) {
          for (let index = linearEvents.length - 1; index >= 0; index -= 1) {
            if (linearEvents[index]?.runId === openRunId) {
              linearEvents.splice(index, 1);
            }
          }
        } else {
          linearEvents.push({
            data: {},
            id: event.id,
            runId: openRunId,
            seq: event.seq,
            sessionId: event.sessionId,
            timestamp: event.timestamp,
            type: HarnessEventType.RUN_COMPLETED,
          });
        }
      }
      openRunIds.clear();
      continue;
    }

    if (event.runId !== undefined) {
      if (event.type === HarnessEventType.RUN_STARTED) {
        openRunIds.add(event.runId);
      } else if (TERMINAL_RUN_EVENT_TYPES.has(event.type)) {
        openRunIds.delete(event.runId);
      }
    }
    linearEvents.push(event);
  }

  return linearEvents;
}

/**
 * 扫描活跃事件流，返回允许发起「从此试运行」的安全节点映射（key 为源事件 seq）。
 * 供 Web 端 Chat 与 Trace 统一复用，确保前后端安全边界完全一致。
 */
export function collectForkableEvents(
  sourceEvents: readonly HarnessEvent[],
): ReadonlyMap<number, ForkableEventDescriptor> {
  const result = new Map<number, ForkableEventDescriptor>();
  let linearEvents: HarnessEvent[];
  try {
    linearEvents = flattenActiveBranchEvents(sourceEvents);
  } catch {
    return result;
  }

  const { runTerminalIndexById } = indexRuns(linearEvents);

  // 预计算每个位置之前/之后是否满足最小协议红线（无孤儿/重复 toolResult、无未结束子代理），
  // 确保与 buildForkedSessionEvents 100% 严格一致。
  const messageState = createMessageSequenceState();
  const openSubAgentIds = new Set<string>();
  const validBeforeIndex: boolean[] = new Array(linearEvents.length);
  const validAfterIndex: boolean[] = new Array(linearEvents.length);

  for (const [index, event] of linearEvents.entries()) {
    validBeforeIndex[index] = !messageState.hasProtocolViolation && openSubAgentIds.size === 0;

    if (event.type === HarnessEventType.MESSAGE_COMPLETED) {
      advanceMessageSequenceState(messageState, event.data);
    } else if (
      event.type === HarnessEventType.SUBAGENT_STARTED &&
      isSubAgentStartedData(event.data)
    ) {
      openSubAgentIds.add(event.data.executionId);
    } else if (
      TERMINAL_SUBAGENT_EVENT_TYPES.has(event.type) &&
      isSubAgentTerminalData(event.data)
    ) {
      openSubAgentIds.delete(event.data.executionId);
    }

    validAfterIndex[index] = !messageState.hasProtocolViolation && openSubAgentIds.size === 0;
  }

  for (const [index, event] of linearEvents.entries()) {
    if (isSubAgentEvent(event)) continue;
    const isRunCompleted = event.runId === undefined || runTerminalIndexById.has(event.runId);
    if (!isRunCompleted) continue;

    // 对 USER 消息（改词重发）：截断到它之前，检查前置切片是否安全。
    if (
      event.type === HarnessEventType.MESSAGE_COMPLETED &&
      isUserMessageData(event.data) &&
      !isInternalAgentMessage(event.data)
    ) {
      if (validBeforeIndex[index]) {
        result.set(event.seq, { includeTargetEvent: false });
      }
      continue;
    }

    if (event.type === HarnessEventType.RUN_STARTED && event.runId !== undefined) {
      const terminalIndex = runTerminalIndexById.get(event.runId);
      if (terminalIndex !== undefined && validAfterIndex[terminalIndex]) {
        result.set(event.seq, { includeTargetEvent: true });
      }
      continue;
    }

    if (TERMINAL_RUN_EVENT_TYPES.has(event.type)) {
      if (validAfterIndex[index]) {
        result.set(event.seq, { includeTargetEvent: true });
      }
      continue;
    }

    if (
      event.type === HarnessEventType.MESSAGE_COMPLETED &&
      (isAssistantMessageData(event.data) || isToolResultMessageData(event.data))
    ) {
      if (validAfterIndex[index]) {
        result.set(event.seq, { includeTargetEvent: true });
      }
      continue;
    }

    if (
      event.type === HarnessEventType.TOOL_COMPLETED ||
      event.type === HarnessEventType.TOOL_FAILED
    ) {
      const effectiveCutIndex = findToolCompletionCutIndex(linearEvents, index);
      if (validAfterIndex[effectiveCutIndex]) {
        result.set(event.seq, { includeTargetEvent: true });
      }
    }
  }

  return result;
}

/**
 * 纯函数分叉管线：将源 Session 事件折叠、安全截断、清洗并重编号为目标新 Session 的初始事件流。
 */
export function buildForkedSessionEvents(
  sourceEvents: readonly HarnessEvent[],
  options: BuildForkedSessionEventsOptions,
): BuildForkedSessionEventsResult {
  const createEventId = options.createEventId ?? defaultCreateEventId;
  const linearEvents = flattenActiveBranchEvents(sourceEvents);

  const hasAnyMessage = linearEvents.some(
    (event) => event.type === HarnessEventType.MESSAGE_COMPLETED,
  );
  if (!hasAnyMessage) {
    throw new SessionForkError(SessionForkErrorCode.EMPTY_SESSION, "当前会话没有可分叉的历史消息");
  }

  const { runStartIndexById, runTerminalIndexById } = indexRuns(linearEvents);

  let slice: HarnessEvent[];
  let effectiveSourceEventSeq: number;
  let prefill: ForkedSessionPrefill | undefined;
  let needsSyntheticCloseForRun: { runId: RunId; timestamp: number } | undefined;

  if (options.upToEventSeq === undefined) {
    // 整段分叉：要求所有 Run 均已终结。
    for (const runId of runStartIndexById.keys()) {
      if (!runTerminalIndexById.has(runId)) {
        throw new SessionForkError(
          SessionForkErrorCode.RUN_NOT_COMPLETED,
          "当前会话有正在运行的任务，无法整段分叉，请选择已完成的历史节点",
        );
      }
    }
    slice = [...linearEvents];
    const lastEvent = linearEvents.at(-1);
    if (!lastEvent) {
      throw new SessionForkError(
        SessionForkErrorCode.EMPTY_SESSION,
        "当前会话没有可分叉的历史消息",
      );
    }
    effectiveSourceEventSeq = lastEvent.seq;
  } else {
    const targetIndex = linearEvents.findIndex((event) => event.seq === options.upToEventSeq);
    const target = linearEvents[targetIndex];
    if (targetIndex < 0 || !target) {
      throw new SessionForkError(
        SessionForkErrorCode.TARGET_NOT_FOUND,
        "分叉目标事件不存在或已被历史分支覆盖",
      );
    }

    if (isSubAgentEvent(target)) {
      throw new SessionForkError(
        SessionForkErrorCode.TARGET_UNSAFE,
        "不能在子代理内部事件处分叉，请选择主 Agent 的历史节点",
      );
    }

    if (target.runId !== undefined && !runTerminalIndexById.has(target.runId)) {
      throw new SessionForkError(
        SessionForkErrorCode.RUN_NOT_COMPLETED,
        "不能从正在运行的任务中分叉，请选择已完成的历史节点",
      );
    }

    const includeTarget = options.includeTargetEvent ?? true;

    if (!includeTarget) {
      if (
        target.type !== HarnessEventType.MESSAGE_COMPLETED ||
        !isUserMessageData(target.data) ||
        isInternalAgentMessage(target.data)
      ) {
        throw new SessionForkError(
          SessionForkErrorCode.TARGET_UNSAFE,
          "仅支持对用户消息执行改词重发分叉",
        );
      }

      prefill = extractPrefillFromUserMessage(target.data);
      const cutIndex = findUserTurnCutIndex(linearEvents, targetIndex, runStartIndexById);
      slice = linearEvents.slice(0, cutIndex);
      effectiveSourceEventSeq = target.seq;

      // 若是同 Run 内的中途插话/追加，原 Run 在截断点尚未关闭，需补齐终态事件以保证新会话空闲。
      if (
        target.runId !== undefined &&
        slice.some(
          (event) => event.runId === target.runId && event.type === HarnessEventType.RUN_STARTED,
        ) &&
        !slice.some(
          (event) => event.runId === target.runId && TERMINAL_RUN_EVENT_TYPES.has(event.type),
        )
      ) {
        needsSyntheticCloseForRun = {
          runId: target.runId,
          timestamp: slice.at(-1)?.timestamp ?? target.timestamp,
        };
      }
    } else if (target.type === HarnessEventType.RUN_STARTED) {
      if (!target.runId) {
        throw new SessionForkError(SessionForkErrorCode.TARGET_UNSAFE, "分叉目标 Run 缺少有效标识");
      }
      const terminalIndex = runTerminalIndexById.get(target.runId);
      const terminalEvent = terminalIndex === undefined ? undefined : linearEvents[terminalIndex];
      if (terminalIndex === undefined || !terminalEvent) {
        throw new SessionForkError(
          SessionForkErrorCode.RUN_NOT_COMPLETED,
          "不能从正在运行的任务中分叉，请选择已完成的历史节点",
        );
      }
      slice = linearEvents.slice(0, terminalIndex + 1);
      effectiveSourceEventSeq = terminalEvent.seq;
    } else if (TERMINAL_RUN_EVENT_TYPES.has(target.type)) {
      slice = linearEvents.slice(0, targetIndex + 1);
      effectiveSourceEventSeq = target.seq;
    } else if (
      (target.type === HarnessEventType.MESSAGE_COMPLETED &&
        (isAssistantMessageData(target.data) || isToolResultMessageData(target.data))) ||
      target.type === HarnessEventType.TOOL_COMPLETED ||
      target.type === HarnessEventType.TOOL_FAILED
    ) {
      const cutIndex =
        target.type === HarnessEventType.TOOL_COMPLETED ||
        target.type === HarnessEventType.TOOL_FAILED
          ? findToolCompletionCutIndex(linearEvents, targetIndex)
          : targetIndex;
      const cutEvent = linearEvents[cutIndex] ?? target;
      const terminalIndex =
        target.runId === undefined ? undefined : runTerminalIndexById.get(target.runId);
      const terminalEvent = terminalIndex === undefined ? undefined : linearEvents[terminalIndex];
      if (
        target.runId !== undefined &&
        terminalIndex !== undefined &&
        terminalEvent !== undefined &&
        !hasAnyCompletedMessageBetween(linearEvents, target.runId, cutIndex, terminalIndex)
      ) {
        // 该节点之后到 Run 终态前已无其他完成消息：一并包含原 Run 终态事件，保持完整轨迹。
        slice = linearEvents.slice(0, terminalIndex + 1);
        effectiveSourceEventSeq = terminalEvent.seq;
      } else {
        // Run 中间节点截断：包含截至目标节点的全部事件，并补齐该 Run 终态以保持新会话空闲。
        slice = linearEvents.slice(0, cutIndex + 1);
        effectiveSourceEventSeq = cutEvent.seq;
        if (target.runId !== undefined) {
          needsSyntheticCloseForRun = {
            runId: target.runId,
            timestamp: cutEvent.timestamp,
          };
        }
      }
    } else {
      throw new SessionForkError(
        SessionForkErrorCode.TARGET_UNSAFE,
        "当前选中的事件不支持直接分叉，请选择用户消息、助手回复、工具结果或已结束的 Run",
      );
    }
  }

  assertValidForkSlice(slice);
  const cleanedSlice = stripUnpairedRuntimeEvents(slice);

  // 重编号并同步修复 CONTEXT_CHECKPOINT_RESTORED.data.sourceEventSeq，校验检查点链一致性。
  const forkedEvents: HarnessEvent[] = [];
  const oldSeqToNewSeq = new Map<number, number>();
  const keptCompactionIds = new Set<string>();
  const includedRunIdSet = new Set<RunId>();
  let messageCount = 0;

  for (const event of cleanedSlice) {
    if (event.type === HarnessEventType.MESSAGE_COMPLETED) {
      messageCount += 1;
    }

    let nextData: unknown;
    if (event.type === HarnessEventType.CONTEXT_COMPACTED && isContextCompactedData(event.data)) {
      if (
        event.data.previousCompactionId !== undefined &&
        !keptCompactionIds.has(event.data.previousCompactionId)
      ) {
        continue;
      }
      if (event.data.sourceMessageCount > messageCount) {
        continue;
      }
      if (event.data.compactionId !== undefined) {
        keptCompactionIds.add(event.data.compactionId);
      }
      nextData = cloneEventData(event.data);
    } else if (
      event.type === HarnessEventType.CONTEXT_CHECKPOINT_RESTORED &&
      isContextCheckpointRestoredData(event.data)
    ) {
      const mappedSeq = oldSeqToNewSeq.get(event.data.sourceEventSeq);
      if (mappedSeq === undefined) {
        continue;
      }
      nextData = {
        sourceEventSeq: mappedSeq,
      } satisfies ContextCheckpointRestoredData;
    } else {
      nextData = cloneEventData(event.data);
    }

    const nextSeq = forkedEvents.length + 1;
    oldSeqToNewSeq.set(event.seq, nextSeq);
    if (event.runId !== undefined) {
      includedRunIdSet.add(event.runId);
    }
    forkedEvents.push(
      buildCanonicalInheritedEvent(event, options.newSessionId, nextSeq, nextData, createEventId),
    );
  }

  if (needsSyntheticCloseForRun !== undefined) {
    const nextSeq = forkedEvents.length + 1;
    includedRunIdSet.add(needsSyntheticCloseForRun.runId);
    forkedEvents.push({
      data: {},
      id: createEventId(),
      inherited: true,
      runId: needsSyntheticCloseForRun.runId,
      seq: nextSeq,
      sessionId: options.newSessionId,
      timestamp: needsSyntheticCloseForRun.timestamp,
      type: HarnessEventType.RUN_COMPLETED,
    });
  }

  // 最终防御校验：保证新事件流不存在任何未闭合的 RUN_STARTED。
  const { runStartIndexById: forkedRunStarts, runTerminalIndexById: forkedRunTerminals } =
    indexRuns(forkedEvents);
  for (const runId of forkedRunStarts.keys()) {
    if (!forkedRunTerminals.has(runId)) {
      throw new SessionForkError(
        SessionForkErrorCode.RUN_NOT_COMPLETED,
        "分叉结果存在未闭合的 Run 状态，无法安全创建分叉会话",
      );
    }
  }

  return {
    effectiveSourceEventSeq,
    events: forkedEvents,
    includedRunIds: [...includedRunIdSet],
    ...(prefill === undefined ? {} : { prefill }),
  };
}
