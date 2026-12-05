import {
  ApprovalDecision,
  type ApprovalDecision as ApprovalDecisionValue,
  type ApprovalResponseDecision,
  type HumanInputHandle,
  type HumanInputRequest,
  type HumanInputRequester,
  UserInputRequestKind,
  UserInputResponseAction,
  type UserInputSubmission,
  type UserInputToolResult,
} from "@pi-harness/agent-runtime";
import type {
  ToolApprovalHandle,
  ToolApprovalRequest,
  ToolApprovalRequester,
} from "@pi-harness/agent-runtime/tool-approval";

const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const INPUT_TIMEOUT_MS = 24 * 60 * 60_000;
const RESOLVED_ID_RETENTION_MS = 10 * 60_000;

export const HumanInteractionErrorCode = {
  CONFLICT: "HUMAN_INTERACTION_ALREADY_RESOLVED",
  INVALID: "HUMAN_INTERACTION_INVALID",
  NOT_FOUND: "HUMAN_INTERACTION_NOT_FOUND",
} as const;

export type HumanInteractionErrorCode =
  (typeof HumanInteractionErrorCode)[keyof typeof HumanInteractionErrorCode];

export class HumanInteractionServiceError extends Error {
  public constructor(
    public readonly code: HumanInteractionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HumanInteractionServiceError";
  }
}

export interface PendingToolApproval extends ToolApprovalRequest {
  expiresAt: number;
}

export interface PendingUserInput extends HumanInputRequest {
  expiresAt: number;
}

export interface PendingInteractionFilter {
  runId?: string;
  sessionId?: string;
}

export interface HumanInteractionLifecycleHooks {
  acquireResumeSlot?: (sessionId: string, signal: AbortSignal) => Promise<void>;
  onInteractionRequested?: (sessionId: string) => void;
  onInteractionSettled?: (sessionId: string) => void;
}

export interface HumanInteractionServiceOptions {
  approvalTimeoutMs?: number;
  inputTimeoutMs?: number;
}

interface PendingApprovalEntry {
  cancel: (reason?: unknown) => void;
  reject: (reason?: unknown) => void;
  removeAbortListener: () => void;
  request: PendingToolApproval;
  resolve: (decision: ApprovalDecisionValue) => void;
  signal: AbortSignal | undefined;
  timeout: NodeJS.Timeout;
}

interface PendingInputEntry {
  cancel: (reason?: unknown) => void;
  reject: (reason?: unknown) => void;
  removeAbortListener: () => void;
  request: PendingUserInput;
  resolve: (result: UserInputToolResult) => void;
  signal: AbortSignal | undefined;
  timeout: NodeJS.Timeout;
}

interface ResumingInteractionEntry {
  cancel: (reason?: unknown) => void;
}

export class HumanInteractionService {
  private readonly approvalTimeoutMs: number;
  private readonly inputTimeoutMs: number;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingInputs = new Map<string, PendingInputEntry>();
  private readonly resumingEntries = new Map<string, ResumingInteractionEntry>();
  private readonly resolvedIds = new Set<string>();
  private hooks: HumanInteractionLifecycleHooks | null = null;

  public constructor(options: HumanInteractionServiceOptions = {}) {
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS;
    this.inputTimeoutMs = options.inputTimeoutMs ?? INPUT_TIMEOUT_MS;
  }

  public setLifecycleHooks(hooks: HumanInteractionLifecycleHooks | null): void {
    this.hooks = hooks;
  }

  public requestApproval: ToolApprovalRequester = (request, signal): ToolApprovalHandle => {
    signal?.throwIfAborted();
    const expiresAt = Date.now() + this.approvalTimeoutMs;
    let resolveResult!: (decision: ApprovalDecisionValue) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<ApprovalDecisionValue>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    void result.catch(() => undefined);

    const cancel = (reason: unknown = new DOMException("工具审批已取消", "AbortError")) => {
      const entry = this.pendingApprovals.get(request.approvalId);
      if (entry !== undefined) {
        clearTimeout(entry.timeout);
        this.pendingApprovals.delete(request.approvalId);
        entry.removeAbortListener();
        this.hooks?.onInteractionSettled?.(request.sessionId);
        rejectResult(reason);
        return;
      }
      this.resumingEntries.get(request.approvalId)?.cancel(reason);
    };
    const abort = () => cancel(signal?.reason);
    const timeout = setTimeout(
      () => this.settleApproval(request.approvalId, ApprovalDecision.EXPIRED),
      this.approvalTimeoutMs,
    );
    timeout.unref();
    this.pendingApprovals.set(request.approvalId, {
      cancel,
      reject: rejectResult,
      removeAbortListener: () => signal?.removeEventListener("abort", abort),
      request: { ...request, expiresAt },
      resolve: resolveResult,
      signal,
      timeout,
    });
    signal?.addEventListener("abort", abort, { once: true });
    this.hooks?.onInteractionRequested?.(request.sessionId);

    return { cancel, expiresAt, result };
  };

  public requestInput: HumanInputRequester = (request, signal): HumanInputHandle => {
    signal?.throwIfAborted();
    const expiresAt = Date.now() + this.inputTimeoutMs;
    let resolveResult!: (result: UserInputToolResult) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<UserInputToolResult>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    void result.catch(() => undefined);

    const cancel = (reason: unknown = new DOMException("用户输入已取消", "AbortError")) => {
      const entry = this.pendingInputs.get(request.inputId);
      if (entry !== undefined) {
        clearTimeout(entry.timeout);
        this.pendingInputs.delete(request.inputId);
        entry.removeAbortListener();
        this.hooks?.onInteractionSettled?.(request.sessionId);
        rejectResult(reason);
        return;
      }
      this.resumingEntries.get(request.inputId)?.cancel(reason);
    };
    const abort = () => cancel(signal?.reason);
    const timeout = setTimeout(
      () => this.settleInput(request.inputId, { status: "expired" }),
      this.inputTimeoutMs,
    );
    timeout.unref();
    const pendingRequest: PendingUserInput = { ...request, expiresAt };
    const eventRequest = {
      expiresAt,
      inputId: request.inputId,
      ...(request.executionId === undefined ? {} : { executionId: request.executionId }),
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.planMarkdown === undefined ? {} : { planMarkdown: request.planMarkdown }),
      questions: request.questions,
    };
    this.pendingInputs.set(request.inputId, {
      cancel,
      reject: rejectResult,
      removeAbortListener: () => signal?.removeEventListener("abort", abort),
      request: pendingRequest,
      resolve: resolveResult,
      signal,
      timeout,
    });
    signal?.addEventListener("abort", abort, { once: true });
    this.hooks?.onInteractionRequested?.(request.sessionId);

    return { cancel, expiresAt, request: eventRequest, result };
  };

  public listPendingApprovals(
    filter: PendingInteractionFilter = {},
  ): readonly PendingToolApproval[] {
    const matches: PendingToolApproval[] = [];
    for (const { request } of this.pendingApprovals.values()) {
      if (filter.sessionId !== undefined && request.sessionId !== filter.sessionId) continue;
      if (filter.runId !== undefined && request.runId !== filter.runId) continue;
      matches.push(request);
    }
    return matches;
  }

  public listPendingInputs(filter: PendingInteractionFilter = {}): readonly PendingUserInput[] {
    const matches: PendingUserInput[] = [];
    for (const { request } of this.pendingInputs.values()) {
      if (filter.sessionId !== undefined && request.sessionId !== filter.sessionId) continue;
      if (filter.runId !== undefined && request.runId !== filter.runId) continue;
      matches.push(request);
    }
    return matches;
  }

  public getCurrentApproval(sessionId: string, runId: string): PendingToolApproval | null {
    return this.listPendingApprovals({ runId, sessionId })[0] ?? null;
  }

  public getCurrentInput(sessionId: string, runId: string): PendingUserInput | null {
    return this.listPendingInputs({ runId, sessionId })[0] ?? null;
  }

  public resolveApproval(
    sessionId: string,
    runId: string,
    approvalId: string,
    decision: ApprovalResponseDecision,
    beforeResolve?: (request: PendingToolApproval) => void,
  ): void {
    const entry = this.requireEntry(this.pendingApprovals, approvalId);
    if (entry.request.sessionId !== sessionId || entry.request.runId !== runId) {
      throw new HumanInteractionServiceError(
        HumanInteractionErrorCode.NOT_FOUND,
        "待处理的工具审批不存在",
      );
    }
    beforeResolve?.(entry.request);
    this.settleApproval(approvalId, decision);
  }

  public resolveInput(
    sessionId: string,
    runId: string,
    inputId: string,
    submission: UserInputSubmission,
  ): void {
    const entry = this.requireEntry(this.pendingInputs, inputId);
    if (entry.request.sessionId !== sessionId || entry.request.runId !== runId) {
      throw new HumanInteractionServiceError(
        HumanInteractionErrorCode.NOT_FOUND,
        "待处理的用户输入不存在",
      );
    }
    if (
      submission.action === UserInputResponseAction.CONFIRM_PLAN &&
      entry.request.kind !== UserInputRequestKind.PLAN_REVIEW
    ) {
      throw new HumanInteractionServiceError(
        HumanInteractionErrorCode.INVALID,
        "当前交互不是计划确认",
      );
    }
    const questionsById = new Map(
      entry.request.questions.map((question) => [question.id, question]),
    );
    if (
      submission.answers.length !== entry.request.questions.length ||
      new Set(submission.answers.map(({ questionId }) => questionId)).size !==
        submission.answers.length
    ) {
      throw new HumanInteractionServiceError(HumanInteractionErrorCode.INVALID, "请回答所有问题");
    }
    for (const answer of submission.answers) {
      const question = questionsById.get(answer.questionId);
      if (
        question === undefined ||
        !answer.value.trim() ||
        (answer.selectedOption === undefined &&
          answer.selectedOptions === undefined &&
          (answer.value.length > 4_000 ||
            (question.allowCustomInput === false &&
              entry.request.kind !== UserInputRequestKind.PLAN_REVIEW))) ||
        (answer.selectedOption !== undefined && answer.selectedOptions !== undefined) ||
        (answer.selectedOptions !== undefined &&
          (!question.multiSelect ||
            answer.selectedOptions.length === 0 ||
            new Set(answer.selectedOptions).size !== answer.selectedOptions.length ||
            answer.selectedOptions.some(
              (selected) => !question.options.some(({ label }) => label === selected),
            ))) ||
        (answer.selectedOption !== undefined &&
          !question.options.some(({ label }) => label === answer.selectedOption))
      ) {
        throw new HumanInteractionServiceError(
          HumanInteractionErrorCode.INVALID,
          "用户输入与当前问题不匹配",
        );
      }
    }
    this.settleInput(inputId, { ...submission, status: "submitted" });
  }

  public close(): void {
    for (const entry of [...this.pendingApprovals.values()]) entry.cancel();
    for (const entry of [...this.pendingInputs.values()]) entry.cancel();
    for (const entry of [...this.resumingEntries.values()]) entry.cancel();
    this.resolvedIds.clear();
  }

  private requireEntry<T>(entries: Map<string, T>, id: string): T {
    const entry = entries.get(id);
    if (entry !== undefined) return entry;
    if (this.resolvedIds.has(id)) {
      throw new HumanInteractionServiceError(HumanInteractionErrorCode.CONFLICT, "交互已经处理");
    }
    throw new HumanInteractionServiceError(
      HumanInteractionErrorCode.NOT_FOUND,
      "待处理的交互不存在",
    );
  }

  private settleApproval(approvalId: string, decision: ApprovalDecisionValue): void {
    const entry = this.pendingApprovals.get(approvalId);
    if (entry === undefined) return;
    // 先立即停止超时计时器，避免排队等待并发槽位期间误触发 5 分钟超时。
    clearTimeout(entry.timeout);
    entry.removeAbortListener();
    this.pendingApprovals.delete(approvalId);
    this.rememberResolved(approvalId);
    this.hooks?.onInteractionSettled?.(entry.request.sessionId);
    this.finishWithResumeSlot(
      approvalId,
      entry.request.sessionId,
      entry.signal,
      () => entry.resolve(decision),
      entry.reject,
    );
  }

  private settleInput(inputId: string, result: UserInputToolResult): void {
    const entry = this.pendingInputs.get(inputId);
    if (entry === undefined) return;
    clearTimeout(entry.timeout);
    entry.removeAbortListener();
    this.pendingInputs.delete(inputId);
    this.rememberResolved(inputId);
    this.hooks?.onInteractionSettled?.(entry.request.sessionId);
    this.finishWithResumeSlot(
      inputId,
      entry.request.sessionId,
      entry.signal,
      () => entry.resolve(result),
      entry.reject,
    );
  }

  private finishWithResumeSlot(
    interactionId: string,
    sessionId: string,
    signal: AbortSignal | undefined,
    onReady: () => void,
    onReject: (reason?: unknown) => void,
  ): void {
    const acquireResumeSlot = this.hooks?.acquireResumeSlot;
    if (acquireResumeSlot === undefined) {
      onReady();
      return;
    }
    if (signal?.aborted) {
      onReject(signal.reason);
      return;
    }
    const resumeController = new AbortController();
    let settled = false;
    const cleanup = () => {
      this.resumingEntries.delete(interactionId);
      signal?.removeEventListener("abort", onSignalAbort);
    };
    const cancelResume = (reason: unknown = new DOMException("交互恢复已取消", "AbortError")) => {
      if (settled) return;
      settled = true;
      cleanup();
      resumeController.abort(reason);
      onReject(reason);
    };
    const onSignalAbort = () => cancelResume(signal?.reason);
    this.resumingEntries.set(interactionId, { cancel: cancelResume });
    signal?.addEventListener("abort", onSignalAbort, { once: true });

    let promise: Promise<void>;
    try {
      promise = acquireResumeSlot(sessionId, resumeController.signal);
    } catch (error: unknown) {
      cancelResume(error);
      return;
    }
    promise.then(
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        onReady();
      },
      (reason: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        onReject(reason);
      },
    );
  }

  private rememberResolved(id: string): void {
    this.resolvedIds.add(id);
    const forget = setTimeout(() => this.resolvedIds.delete(id), RESOLVED_ID_RETENTION_MS);
    forget.unref();
  }
}
