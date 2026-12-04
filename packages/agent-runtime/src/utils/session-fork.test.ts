import assert from "node:assert/strict";
import test from "node:test";
import { PlanStepStatus, TodoStatus } from "@pi-harness/tools";
import {
  ApprovalDecision,
  CommandProcessStatus,
  ContextCompactionReason,
  ContextCompactionStrategy,
  type HarnessEvent,
  HarnessEventType,
  selectActiveSessionEvents,
} from "../harness-event.js";
import { RunMode, UserContextReferenceKind } from "../user-input.js";
import {
  buildForkedSessionEvents,
  collectForkableEvents,
  SessionForkError,
  SessionForkErrorCode,
} from "./session-fork.js";

const SOURCE_SESSION_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const RUN_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RUN_3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const RUN_EVENTS_TAIL_REGEX =
  /,"runId":"([^"]+)","seq":\d+,"sessionId":"[^"]+","timestamp":\d+,"type":"([^"]+)"}$/;
const USAGE_EVENTS_TAIL_REGEX = /,"timestamp":(\d+),"type":"([^"]+)"}$/;

function createDeterministicIdFactory(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  };
}

function makeUserMessage(
  prompt: string,
  options?: {
    attachments?: Array<{ mimeType: string; name: string; size: number }>;
    mode?: RunMode;
    references?: Array<{ kind: UserContextReferenceKind; path: string }>;
  },
) {
  return {
    ...(options?.attachments ? { attachments: options.attachments } : {}),
    content: [{ text: prompt, type: "text" }],
    ...(options?.references ? { contextReferences: options.references } : {}),
    displayText: prompt,
    ...(options?.mode ? { mode: options.mode } : {}),
    role: "user",
    timestamp: 1_700_000_000_000,
  };
}

function makeAssistantMessage(
  text: string,
  options?: {
    toolCalls?: Array<{ id: string; name: string }>;
    totalTokens?: number;
  },
) {
  const content: Array<Record<string, unknown>> = [{ text, type: "text" }];
  for (const call of options?.toolCalls ?? []) {
    content.push({ arguments: {}, id: call.id, name: call.name, type: "toolCall" });
  }
  return {
    content,
    model: "test-model",
    provider: "openai",
    role: "assistant",
    stopReason: options?.toolCalls?.length ? "toolUse" : "stop",
    timestamp: 1_700_000_000_100,
    usage: {
      cacheRead: 0,
      cacheWrite: 0,
      cost: { cacheRead: 0, cacheWrite: 0, input: 0.01, output: 0.02, total: 0.03 },
      input: 100,
      output: 50,
      totalTokens: options?.totalTokens ?? 150,
    },
  };
}

function makeToolResultMessage(toolCallId: string, toolName: string) {
  return {
    content: [{ text: "ok", type: "text" }],
    isError: false,
    role: "toolResult",
    timestamp: 1_700_000_000_200,
    toolCallId,
    toolName,
  };
}

function buildTwoTurnEvents(): HarnessEvent[] {
  return [
    {
      data: { modelId: "gpt-test", providerId: "openai" },
      id: "e-1",
      runId: RUN_1,
      seq: 1,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1001,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: {
        tools: [{ description: "Search", name: "mcp__search", parameters: {} }],
      },
      id: "e-2",
      runId: RUN_1,
      seq: 2,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1002,
      type: HarnessEventType.RUN_TOOLS_LOADED,
    },
    {
      data: makeUserMessage("第一轮提问"),
      id: "e-3",
      runId: RUN_1,
      seq: 3,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1003,
      type: HarnessEventType.MESSAGE_STARTED,
    },
    {
      data: makeUserMessage("第一轮提问"),
      id: "e-4",
      runId: RUN_1,
      seq: 4,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1004,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {
        steps: [{ id: "s1", status: PlanStepStatus.IN_PROGRESS, title: "检查代码" }],
        summary: "执行计划",
      },
      id: "e-5",
      runId: RUN_1,
      seq: 5,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1005,
      type: HarnessEventType.PLAN_UPDATED,
    },
    {
      data: {
        items: [{ content: "跑测试", id: "t1", status: TodoStatus.PENDING }],
      },
      id: "e-6",
      runId: RUN_1,
      seq: 6,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1006,
      type: HarnessEventType.TODO_UPDATED,
    },
    {
      data: makeAssistantMessage("先调工具", { toolCalls: [{ id: "tc-1", name: "read_file" }] }),
      id: "e-7",
      runId: RUN_1,
      seq: 7,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1007,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeToolResultMessage("tc-1", "read_file"),
      id: "e-8",
      runId: RUN_1,
      seq: 8,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1008,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("第一轮最终答复", { totalTokens: 321 }),
      id: "e-9",
      runId: RUN_1,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1009,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "e-10",
      runId: RUN_1,
      seq: 10,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1010,
      type: HarnessEventType.RUN_COMPLETED,
    },
    {
      data: { modelId: "gpt-test", providerId: "openai" },
      id: "e-11",
      runId: RUN_2,
      seq: 11,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2001,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: makeUserMessage("第二轮提问", {
        attachments: [{ mimeType: "application/pdf", name: "spec.pdf", size: 1024 }],
        mode: RunMode.PLAN,
        references: [{ kind: UserContextReferenceKind.FILE, path: "src/app.ts" }],
      }),
      id: "e-12",
      runId: RUN_2,
      seq: 12,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2002,
      type: HarnessEventType.MESSAGE_STARTED,
    },
    {
      data: makeUserMessage("第二轮提问", {
        attachments: [{ mimeType: "application/pdf", name: "spec.pdf", size: 1024 }],
        mode: RunMode.PLAN,
        references: [{ kind: UserContextReferenceKind.FILE, path: "src/app.ts" }],
      }),
      id: "e-13",
      runId: RUN_2,
      seq: 13,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2003,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("第二轮答复", { totalTokens: 456 }),
      id: "e-14",
      runId: RUN_2,
      seq: 14,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2004,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "e-15",
      runId: RUN_2,
      seq: 15,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2005,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];
}

test("whole-session fork preserves working state, usage display, inherited marker, and JSONL tail regex order", () => {
  const source = buildTwoTurnEvents();
  const result = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    newSessionId: TARGET_SESSION_ID,
  });

  assert.equal(result.effectiveSourceEventSeq, 15);
  assert.equal(result.prefill, undefined);
  assert.deepEqual(result.includedRunIds, [RUN_1, RUN_2]);
  assert.equal(result.events.length, source.length);

  for (const [index, event] of result.events.entries()) {
    assert.equal(event.seq, index + 1);
    assert.equal(event.sessionId, TARGET_SESSION_ID);
    assert.equal(event.inherited, true);
    assert.notEqual(event.id, source[index]?.id);

    const line = JSON.stringify(event);
    assert.ok(USAGE_EVENTS_TAIL_REGEX.test(line), `Usage tail regex mismatch: ${line}`);
    if (event.runId !== undefined) {
      assert.ok(RUN_EVENTS_TAIL_REGEX.test(line), `Run tail regex mismatch: ${line}`);
    }
  }

  // 验证保留原始 token 数字展示，供 Trace / 单会话使用。
  const firstFinalReply = result.events[8];
  assert.equal(
    (firstFinalReply?.data as { usage?: { totalTokens?: number } })?.usage?.totalTokens,
    321,
  );
  assert.equal(result.events[4]?.type, HarnessEventType.PLAN_UPDATED);
  assert.equal(result.events[5]?.type, HarnessEventType.TODO_UPDATED);
  assert.equal(result.events[1]?.type, HarnessEventType.RUN_TOOLS_LOADED);
});

test("user message fork (reword mode) cuts before target run and extracts prompt, references, mode, and attachment flag", () => {
  const source = buildTwoTurnEvents();
  const result = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: false,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 13,
  });

  assert.equal(result.effectiveSourceEventSeq, 13);
  assert.deepEqual(result.includedRunIds, [RUN_1]);
  assert.equal(result.events.length, 10);
  assert.equal(result.events.at(-1)?.type, HarnessEventType.RUN_COMPLETED);
  assert.equal(result.events.at(-1)?.runId, RUN_1);
  assert.deepEqual(result.prefill, {
    hadAttachments: true,
    mode: RunMode.PLAN,
    prompt: "第二轮提问",
    references: [{ kind: UserContextReferenceKind.FILE, path: "src/app.ts" }],
  });
});

test("user message fork on first user message yields empty history with prefill", () => {
  const source = buildTwoTurnEvents();
  const result = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: false,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 4,
  });

  assert.equal(result.effectiveSourceEventSeq, 4);
  assert.equal(result.events.length, 0);
  assert.deepEqual(result.includedRunIds, []);
  assert.equal(result.prefill?.prompt, "第一轮提问");
  assert.equal(result.prefill?.hadAttachments, false);
});

test("assistant, tool, and run node forks extend cleanly to completed run boundary or synthetically close mid-run cuts", () => {
  const source = buildTwoTurnEvents();

  // 选项 A：中间带 toolCall 的 assistant 回复（seq=7）也允许分叉，自动补齐该 Run 终态（由 pi-ai 兜底合成缺失 toolResult）
  const fromToolCallAssistant = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: true,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 7,
  });
  assert.equal(fromToolCallAssistant.effectiveSourceEventSeq, 7);
  assert.equal(fromToolCallAssistant.events.at(-1)?.type, HarnessEventType.RUN_COMPLETED);
  assert.equal(fromToolCallAssistant.events.at(-1)?.runId, RUN_1);

  // toolResult（seq=8）处分叉应保留工具结果并补齐该 Run 终态
  const fromToolResult = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: true,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 8,
  });
  assert.equal(fromToolResult.effectiveSourceEventSeq, 8);
  assert.equal(fromToolResult.events.at(-1)?.type, HarnessEventType.RUN_COMPLETED);

  // 第 1 轮最终 assistant 回复（seq=9）应顺带包含 seq=10 的 RUN_COMPLETED
  const fromAssistant = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: true,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 9,
  });
  assert.equal(fromAssistant.effectiveSourceEventSeq, 10);
  assert.equal(fromAssistant.events.length, 10);
  assert.equal(fromAssistant.events.at(-1)?.type, HarnessEventType.RUN_COMPLETED);

  // RUN_STARTED（seq=1）应延展到 RUN_1 终态（seq=10）
  const fromRunStart = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: true,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 1,
  });
  assert.equal(fromRunStart.effectiveSourceEventSeq, 10);
  assert.deepEqual(fromRunStart.includedRunIds, [RUN_1]);
});

test("active running session rejects whole-session fork and active-run node, but allows forking earlier completed run", () => {
  const source = buildTwoTurnEvents().slice(0, 13); // RUN_2 停在 user MESSAGE_COMPLETED，无终态

  assert.throws(
    () =>
      buildForkedSessionEvents(source, {
        newSessionId: TARGET_SESSION_ID,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.RUN_NOT_COMPLETED,
  );

  assert.throws(
    () =>
      buildForkedSessionEvents(source, {
        includeTargetEvent: false,
        newSessionId: TARGET_SESSION_ID,
        upToEventSeq: 13,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.RUN_NOT_COMPLETED,
  );

  // 历史已完结的 RUN_1 仍可安全分叉
  const historical = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: true,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 10,
  });
  assert.deepEqual(historical.includedRunIds, [RUN_1]);
  assert.equal(historical.events.length, 10);
});

test("strips MESSAGE_BRANCH_STARTED and orphaned run fragments so forked JSONL reloads cleanly", () => {
  const source: HarnessEvent[] = [
    {
      data: { modelId: "m", providerId: "p" },
      id: "old-run-start",
      runId: RUN_1,
      seq: 1,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 100,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: makeUserMessage("旧消息"),
      id: "old-user-msg",
      runId: RUN_1,
      seq: 2,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 101,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("旧答复"),
      id: "old-asst-msg",
      runId: RUN_1,
      seq: 3,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 102,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "old-run-end",
      runId: RUN_1,
      seq: 4,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 103,
      type: HarnessEventType.RUN_COMPLETED,
    },
    {
      data: { sourceEventId: "old-user-msg" },
      id: "branch-1",
      seq: 5,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 200,
      type: HarnessEventType.MESSAGE_BRANCH_STARTED,
    },
    {
      data: { modelId: "m", providerId: "p" },
      id: "new-run-start",
      runId: RUN_2,
      seq: 6,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 201,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: makeUserMessage("改写后消息"),
      id: "new-user-msg",
      runId: RUN_2,
      seq: 7,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 202,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("改写后答复"),
      id: "new-asst-msg",
      runId: RUN_2,
      seq: 8,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 203,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "new-run-end",
      runId: RUN_2,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 204,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];

  const result = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    newSessionId: TARGET_SESSION_ID,
  });

  // 不包含旧分支、不包含 MESSAGE_BRANCH_STARTED、不包含孤立 RUN_1
  assert.deepEqual(result.includedRunIds, [RUN_2]);
  assert.equal(
    result.events.some((event) => event.type === HarnessEventType.MESSAGE_BRANCH_STARTED),
    false,
  );
  assert.equal(result.events.length, 4);
  // 再次跑 selectActiveSessionEvents 必须零异常
  const reselected = selectActiveSessionEvents(result.events);
  assert.equal(reselected.length, 4);
});

test("remaps CONTEXT_CHECKPOINT_RESTORED sourceEventSeq after renumbering and strips unpaired runtime events", () => {
  const source: HarnessEvent[] = [
    {
      data: { modelId: "m", providerId: "p" },
      id: "r1-start",
      runId: RUN_1,
      seq: 1,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 100,
      type: HarnessEventType.RUN_STARTED,
    },
    // 未配对的 COMMAND_STARTED 与 APPROVAL_REQUESTED，将被清洗导致后续 seq 整体前移
    {
      data: {
        command: "sleep 999",
        durationMs: 10,
        exitCode: null,
        output: "",
        outputBytes: 0,
        processId: "99999999-9999-4999-8999-999999999999",
        runId: RUN_1,
        sandbox: "isolated",
        sessionId: SOURCE_SESSION_ID,
        signal: null,
        startedAt: 101,
        status: CommandProcessStatus.RUNNING,
        toolCallId: "cmd-tc",
        truncated: false,
      },
      id: "unpaired-cmd",
      runId: RUN_1,
      seq: 2,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 101,
      type: HarnessEventType.COMMAND_STARTED,
    },
    {
      data: {
        approvalId: "88888888-8888-4888-8888-888888888888",
        expiresAt: 9999,
        risk: "write",
        summary: "write",
        target: "a.txt",
        toolCallId: "app-tc",
        toolName: "write_file",
      },
      id: "unpaired-approval",
      runId: RUN_1,
      seq: 3,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 102,
      type: HarnessEventType.APPROVAL_REQUESTED,
    },
    // 已配对的审批应保留
    {
      data: {
        approvalId: "77777777-7777-4777-8777-777777777777",
        expiresAt: 9999,
        risk: "write",
        summary: "write",
        target: "b.txt",
        toolCallId: "app-tc-2",
        toolName: "write_file",
      },
      id: "paired-approval-req",
      runId: RUN_1,
      seq: 4,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 103,
      type: HarnessEventType.APPROVAL_REQUESTED,
    },
    {
      data: {
        approvalId: "77777777-7777-4777-8777-777777777777",
        decision: ApprovalDecision.APPROVED,
        toolCallId: "app-tc-2",
        toolName: "write_file",
      },
      id: "paired-approval-res",
      runId: RUN_1,
      seq: 5,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 104,
      type: HarnessEventType.APPROVAL_RESOLVED,
    },
    {
      data: makeUserMessage("消息1"),
      id: "u1",
      runId: RUN_1,
      seq: 6,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 105,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("回复1"),
      id: "a1",
      runId: RUN_1,
      seq: 7,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 106,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {
        afterTokens: 500,
        beforeTokens: 5000,
        checkpoint: {
          blockers: [],
          completed: [],
          constraints: [],
          decisions: [],
          nextAction: "继续",
          objective: "阶段摘要",
          pending: [],
        },
        compactedMessageCount: 2,
        compactionId: "cmp-1",
        compactionReason: ContextCompactionReason.THRESHOLD,
        compactionStrategy: ContextCompactionStrategy.MODEL,
        sourceMessageCount: 2,
      },
      id: "cmp-event",
      runId: RUN_1,
      seq: 8,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 107,
      type: HarnessEventType.CONTEXT_COMPACTED,
    },
    {
      data: {},
      id: "r1-end",
      runId: RUN_1,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 108,
      type: HarnessEventType.RUN_COMPLETED,
    },
    {
      data: { sourceEventSeq: 8 },
      id: "restore-event",
      seq: 10,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 109,
      type: HarnessEventType.CONTEXT_CHECKPOINT_RESTORED,
    },
  ];

  const result = buildForkedSessionEvents(source, {
    createEventId: createDeterministicIdFactory(),
    newSessionId: TARGET_SESSION_ID,
  });

  // 2 条未配对运行时事件被清理，10 -> 8 条
  assert.equal(result.events.length, 8);
  const compacted = result.events.find(
    (event) => event.type === HarnessEventType.CONTEXT_COMPACTED,
  );
  const restored = result.events.find(
    (event) => event.type === HarnessEventType.CONTEXT_CHECKPOINT_RESTORED,
  );
  assert.ok(compacted);
  assert.ok(restored);
  assert.equal(compacted.seq, 6);
  assert.equal((restored.data as { sourceEventSeq: number }).sourceEventSeq, 6);
});

test("rejects empty session, internal user messages, missing targets, and exposes consistent collectForkableEvents", () => {
  assert.throws(
    () =>
      buildForkedSessionEvents([], {
        newSessionId: TARGET_SESSION_ID,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.EMPTY_SESSION,
  );

  const withInternalAndActive: HarnessEvent[] = [
    ...buildTwoTurnEvents().slice(0, 10),
    {
      data: { modelId: "m", providerId: "p" },
      id: "r3-start",
      runId: RUN_3,
      seq: 11,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 3001,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: { content: "continue", isInternal: true, role: "user", timestamp: 3002 },
      id: "r3-internal",
      runId: RUN_3,
      seq: 12,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 3002,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("继续完成"),
      id: "r3-asst",
      runId: RUN_3,
      seq: 13,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 3003,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "r3-end",
      runId: RUN_3,
      seq: 14,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 3004,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];

  // 内部消息 seq=12 不允许作为改词重发目标
  assert.throws(
    () =>
      buildForkedSessionEvents(withInternalAndActive, {
        includeTargetEvent: false,
        newSessionId: TARGET_SESSION_ID,
        upToEventSeq: 12,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.TARGET_UNSAFE,
  );

  // 不存在的 seq 抛 TARGET_NOT_FOUND
  assert.throws(
    () =>
      buildForkedSessionEvents(withInternalAndActive, {
        newSessionId: TARGET_SESSION_ID,
        upToEventSeq: 999,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.TARGET_NOT_FOUND,
  );

  const forkable = collectForkableEvents(withInternalAndActive);
  assert.deepEqual(forkable.get(1), { includeTargetEvent: true }); // RUN_1 start
  assert.deepEqual(forkable.get(4), { includeTargetEvent: false }); // User 1
  assert.deepEqual(forkable.get(7), { includeTargetEvent: true }); // Assistant with toolCall (Option A)
  assert.deepEqual(forkable.get(8), { includeTargetEvent: true }); // ToolResult (Option A)
  assert.deepEqual(forkable.get(9), { includeTargetEvent: true }); // Final Assistant 1
  assert.deepEqual(forkable.get(10), { includeTargetEvent: true }); // RUN_1 end
  assert.equal(forkable.has(12), false); // Internal user message
  assert.deepEqual(forkable.get(13), { includeTargetEvent: true }); // Final Assistant 3
  assert.deepEqual(forkable.get(14), { includeTargetEvent: true }); // RUN_3 end
});

test("option A allows mid-run steer, failed runs, and post-abort unclosed toolCall recovery, while rejecting orphan/duplicate toolResult", () => {
  // 场景 A：同 Run 内在 toolResult 后 steer 插入 user2，允许对 user2 分叉（自动关闭 RUN_1）
  const steerAfterToolResult: HarnessEvent[] = [
    ...buildTwoTurnEvents().slice(0, 8), // run1 -> user1 -> asst(tc-1) -> toolResult(tc-1)
    {
      data: { turnIndex: 2 },
      id: "steer-turn-start",
      runId: RUN_1,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1009,
      type: HarnessEventType.TURN_STARTED,
    },
    {
      data: makeUserMessage("插话改方向"),
      id: "steer-user",
      runId: RUN_1,
      seq: 10,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1009,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("按新方向完成"),
      id: "steer-asst",
      runId: RUN_1,
      seq: 11,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1010,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "steer-end",
      runId: RUN_1,
      seq: 12,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1011,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];
  assert.deepEqual(collectForkableEvents(steerAfterToolResult).get(10), {
    includeTargetEvent: false,
  });
  const forkedSteer = buildForkedSessionEvents(steerAfterToolResult, {
    createEventId: createDeterministicIdFactory(),
    includeTargetEvent: false,
    newSessionId: TARGET_SESSION_ID,
    upToEventSeq: 10,
  });
  assert.equal(forkedSteer.prefill?.prompt, "插话改方向");
  assert.equal(forkedSteer.events.at(-1)?.type, HarnessEventType.RUN_COMPLETED);
  // 紧邻 steer user 的空 turn.started（seq=9）应一并裁掉
  assert.equal(
    forkedSteer.events.some((event) => event.type === HarnessEventType.TURN_STARTED),
    false,
  );

  // 场景 B：Run 1 在 toolCall 后直接被中止（无 toolResult），后续 Run 2 正常继续，以及 Run 3 失败
  const abortedThenRecovered: HarnessEvent[] = [
    ...buildTwoTurnEvents().slice(0, 7), // run1 -> user1 -> asst(tc-1)，故意缺 toolResult
    {
      data: { code: "RUN_ABORTED", message: "Agent run was aborted" },
      id: "r1-abort",
      runId: RUN_1,
      seq: 8,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1008,
      type: HarnessEventType.RUN_ABORTED,
    },
    {
      data: { modelId: "m", providerId: "p" },
      id: "r2-s",
      runId: RUN_2,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2001,
      type: HarnessEventType.RUN_STARTED,
    },
    {
      data: makeUserMessage("继续"),
      id: "r2-u",
      runId: RUN_2,
      seq: 10,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2002,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {
        ...makeAssistantMessage(""),
        content: [],
        errorMessage: "Agent run failed",
        stopReason: "error",
      },
      id: "r2-a-err",
      runId: RUN_2,
      seq: 11,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2003,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: { code: "RUN_FAILED", message: "Agent run failed" },
      id: "r2-fail",
      runId: RUN_2,
      seq: 12,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 2004,
      type: HarnessEventType.RUN_FAILED,
    },
  ];
  const recoveredForkable = collectForkableEvents(abortedThenRecovered);
  assert.deepEqual(recoveredForkable.get(8), { includeTargetEvent: true }); // RUN_1 aborted
  assert.deepEqual(recoveredForkable.get(9), { includeTargetEvent: true }); // RUN_2 start
  assert.deepEqual(recoveredForkable.get(10), { includeTargetEvent: false }); // RUN_2 user
  assert.deepEqual(recoveredForkable.get(11), { includeTargetEvent: true }); // RUN_2 error assistant
  assert.deepEqual(recoveredForkable.get(12), { includeTargetEvent: true }); // RUN_2 failed

  const wholeFork = buildForkedSessionEvents(abortedThenRecovered, {
    createEventId: createDeterministicIdFactory(),
    newSessionId: TARGET_SESSION_ID,
  });
  assert.deepEqual(wholeFork.includedRunIds, [RUN_1, RUN_2]);
  assert.equal(wholeFork.effectiveSourceEventSeq, 12);

  // 场景 C：孤儿 toolResult（无前置 toolCall）必须拒绝
  const orphanToolResult: HarnessEvent[] = [
    ...buildTwoTurnEvents().slice(0, 4),
    {
      data: makeToolResultMessage("ghost-tc", "read_file"),
      id: "orphan-tr",
      runId: RUN_1,
      seq: 5,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1005,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: makeAssistantMessage("恢复答复"),
      id: "after-orphan",
      runId: RUN_1,
      seq: 6,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1006,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "orphan-end",
      runId: RUN_1,
      seq: 7,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1007,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];
  assert.equal(collectForkableEvents(orphanToolResult).has(6), false);
  assert.throws(
    () =>
      buildForkedSessionEvents(orphanToolResult, {
        newSessionId: TARGET_SESSION_ID,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.TARGET_UNSAFE,
  );

  // 场景 D：同一 toolCallId 重复 toolResult 必须拒绝
  const duplicateToolResult: HarnessEvent[] = [
    ...buildTwoTurnEvents().slice(0, 8), // tc-1 已有 1 条 toolResult
    {
      data: makeToolResultMessage("tc-1", "read_file"),
      id: "dup-tr",
      runId: RUN_1,
      seq: 9,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1009,
      type: HarnessEventType.MESSAGE_COMPLETED,
    },
    {
      data: {},
      id: "dup-end",
      runId: RUN_1,
      seq: 10,
      sessionId: SOURCE_SESSION_ID,
      timestamp: 1010,
      type: HarnessEventType.RUN_COMPLETED,
    },
  ];
  assert.equal(collectForkableEvents(duplicateToolResult).has(9), false);
  assert.throws(
    () =>
      buildForkedSessionEvents(duplicateToolResult, {
        newSessionId: TARGET_SESSION_ID,
      }),
    (error: unknown) =>
      error instanceof SessionForkError && error.code === SessionForkErrorCode.TARGET_UNSAFE,
  );
});
