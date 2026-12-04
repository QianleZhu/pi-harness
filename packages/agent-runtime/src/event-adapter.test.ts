import assert from "node:assert/strict";
import test from "node:test";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { type AgentEventAdapterContext, adaptAgentEvent } from "./event-adapter.js";
import { HarnessEventType } from "./harness-event.js";
import { RunMode } from "./user-input.js";

const BASE_CONTEXT: AgentEventAdapterContext = {
  contexts: [],
  maxTokens: 4096,
  modelId: "test-model",
  mode: RunMode.DEFAULT,
  providerId: "openai",
  systemPrompt: "sys",
  thinkingLevel: "off",
  tools: [],
  turnIndex: 2,
};

test("adaptAgentEvent preserves native pi-agent-core turn_start and turn_end events", () => {
  const started = adaptAgentEvent({ type: "turn_start" }, BASE_CONTEXT);
  assert.deepEqual(started, {
    data: { turnIndex: 2 },
    type: HarnessEventType.TURN_STARTED,
  });

  const completedEvent: Extract<AgentEvent, { type: "turn_end" }> = {
    message: {
      api: "openai-responses",
      content: [{ text: "done", type: "text" }],
      model: "test-model",
      provider: "openai",
      role: "assistant",
      stopReason: "toolUse",
      timestamp: 1_700_000_000_000,
      usage: {
        cacheRead: 0,
        cacheWrite: 0,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
        input: 10,
        output: 5,
        totalTokens: 15,
      },
    },
    toolResults: [
      {
        content: [{ text: "ok", type: "text" }],
        details: {},
        isError: false,
        role: "toolResult",
        timestamp: 1_700_000_000_100,
        toolCallId: "tc-1",
        toolName: "read_file",
      },
    ],
    type: "turn_end",
  };
  const completed = adaptAgentEvent(completedEvent, BASE_CONTEXT);
  assert.deepEqual(completed, {
    data: {
      stopReason: "toolUse",
      toolResultCount: 1,
      turnIndex: 2,
    },
    type: HarnessEventType.TURN_COMPLETED,
  });
});
