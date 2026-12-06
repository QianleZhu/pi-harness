import type { AgentMessage } from "@pi-harness/agent-runtime";
import { SchedulerTraceCompactionMode } from "../schemas/scheduler-trace.js";
import {
  type SchedulerSegmentEntry,
  SchedulerSegmentEntryKind,
} from "../storage/scheduler-segment-store.js";

export const SCHEDULER_COMPACTION_MASK_THRESHOLD_CHARS = 500;
export const SCHEDULER_COMPACTION_RESERVE_TOKENS = 16_000;
export const SCHEDULER_COMPACTION_KEEP_RECENT_TOKENS = 12_000;
const CHARS_PER_TOKEN = 3.5;

export interface SchedulerCompactionPlan {
  compactionMode: SchedulerTraceCompactionMode;
  estimatedPromptTokens: number;
  messages: AgentMessage[];
  nextCompactedBeforeSeq: number;
  nextMaskedBeforeSeq: number;
  nextRollingSummary: string;
}

export interface RunHybridCompactionInput {
  compactedBeforeSeq: number;
  contextWindow: number;
  entries: readonly SchedulerSegmentEntry[];
  maskedBeforeSeq: number;
  rollingSummary: string;
  summarize: (existingSummary: string, transcript: string) => Promise<string>;
  systemPromptChars: number;
}

function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateMessageTokens(message: AgentMessage): number {
  if (message.role === "user") {
    if (typeof message.content === "string") {
      return estimateTextTokens(message.content) + 8;
    }
    const chars = message.content.reduce(
      (sum, part) => sum + (part.type === "text" ? part.text.length : 120),
      0,
    );
    return Math.ceil(chars / CHARS_PER_TOKEN) + 8;
  }
  if (message.role === "assistant") {
    const chars = message.content.reduce((sum, part) => {
      if (part.type === "text") return sum + part.text.length;
      if (part.type === "thinking") return sum + part.thinking.length;
      if (part.type === "toolCall") return sum + JSON.stringify(part.arguments ?? {}).length + 40;
      return sum + 40;
    }, 0);
    return Math.ceil(chars / CHARS_PER_TOKEN) + 12;
  }
  if (message.role === "toolResult") {
    const chars = message.content.reduce(
      (sum, part) => sum + (part.type === "text" ? part.text.length : 80),
      0,
    );
    return Math.ceil(chars / CHARS_PER_TOKEN) + 12;
  }
  return 24;
}

function maskSingleMessage(message: AgentMessage): AgentMessage {
  if (message.role === "toolResult") {
    const totalChars = message.content.reduce(
      (sum, part) => sum + (part.type === "text" ? part.text.length : 0),
      0,
    );
    if (totalChars <= SCHEDULER_COMPACTION_MASK_THRESHOLD_CHARS) return message;
    return {
      ...message,
      content: [
        {
          text: `[masked toolResult: ${message.toolName}, ${totalChars} chars omitted]`,
          type: "text",
        },
      ],
    };
  }
  if (message.role === "assistant") {
    let changed = false;
    const nextContent = message.content.map((part) => {
      if (part.type !== "toolCall") return part;
      const serialized = JSON.stringify(part.arguments ?? {});
      if (serialized.length <= SCHEDULER_COMPACTION_MASK_THRESHOLD_CHARS) return part;
      changed = true;
      return {
        ...part,
        arguments: {
          _masked: `omitted ${serialized.length} chars of ${part.name} arguments`,
        },
      };
    });
    return changed ? { ...message, content: nextContent } : message;
  }
  return message;
}

function segmentEntryToMessage(
  entry: SchedulerSegmentEntry,
  orderSeq: number,
): {
  message: AgentMessage;
  seq: number;
} {
  if (entry.kind === SchedulerSegmentEntryKind.NOTICE) {
    return {
      message: {
        content: `[后台静默通知 · ${entry.source}] ${entry.text}`,
        role: "user",
        timestamp: entry.timestamp,
      },
      seq: orderSeq,
    };
  }
  return {
    message: entry.message,
    seq: entry.seq,
  };
}

function formatMessagesForSummary(
  items: readonly { message: AgentMessage; seq: number }[],
): string {
  const lines: string[] = [];
  for (const { message } of items) {
    if (message.role === "user") {
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
      lines.push(`USER: ${text.slice(0, 1_000)}`);
    } else if (message.role === "assistant") {
      const text = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      const tools = message.content
        .flatMap((part) => (part.type === "toolCall" ? [part.name] : []))
        .join(", ");
      if (text) lines.push(`ASSISTANT: ${text.slice(0, 1_000)}`);
      if (tools) lines.push(`ASSISTANT_TOOLS: ${tools}`);
    } else if (message.role === "toolResult") {
      const text = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      lines.push(`TOOL(${message.toolName}): ${text.slice(0, 400)}`);
    }
  }
  return lines.join("\n").slice(0, 24_000);
}

/**
 * 在当前分段（active_segment_id）内执行两阶段 Hybrid 压缩（严格 Pizza 风格）：
 * 1. 仅保留 seq > compactedBeforeSeq 的段内条目；对 seq <= maskedBeforeSeq 先应用 mask；
 * 2. 若总估算 token 超出阈值 (contextWindow - reserveTokens)：
 *    - 阶段 1（mask，零 LLM 成本）：将较旧工具入参/出参（> 500 字符）替换为紧凑占位符；
 *      若降到 threshold * 0.8 以下则更新 maskedBeforeSeq 直接结束；
 *    - 阶段 2（summary）：仍超预算则保留最近 keepRecentTokens 原文，将更早条目增量压缩入 rollingSummary 并推进 compactedBeforeSeq。
 */
export async function runSchedulerHybridCompaction(
  input: RunHybridCompactionInput,
): Promise<SchedulerCompactionPlan> {
  const contextWindow = Math.max(8_192, input.contextWindow);
  const reserveTokens = Math.min(
    SCHEDULER_COMPACTION_RESERVE_TOKENS,
    Math.floor(contextWindow * 0.25),
  );
  const threshold = Math.max(2_048, contextWindow - reserveTokens);
  const maskTarget = Math.floor(threshold * 0.8);
  const keepRecentBudget = Math.min(
    SCHEDULER_COMPACTION_KEEP_RECENT_TOKENS,
    Math.floor(threshold * 0.35),
  );

  let syntheticSeq = 0;
  const activeItems = input.entries
    .map((entry) => {
      syntheticSeq =
        entry.kind === SchedulerSegmentEntryKind.MESSAGE
          ? Math.max(syntheticSeq + 1, entry.seq)
          : syntheticSeq + 1;
      return segmentEntryToMessage(entry, syntheticSeq);
    })
    .filter((item) => item.seq > input.compactedBeforeSeq)
    .map((item) => ({
      message: item.seq <= input.maskedBeforeSeq ? maskSingleMessage(item.message) : item.message,
      seq: item.seq,
    }));

  const baseTokens = Math.ceil(input.systemPromptChars / CHARS_PER_TOKEN);
  const estimateTotal = (items: readonly { message: AgentMessage }[]) =>
    baseTokens + items.reduce((sum, item) => sum + estimateMessageTokens(item.message), 0);

  const initialTokens = estimateTotal(activeItems);
  if (initialTokens <= threshold || activeItems.length <= 2) {
    return {
      compactionMode: SchedulerTraceCompactionMode.NONE,
      estimatedPromptTokens: initialTokens,
      messages: activeItems.map((item) => item.message),
      nextCompactedBeforeSeq: input.compactedBeforeSeq,
      nextMaskedBeforeSeq: input.maskedBeforeSeq,
      nextRollingSummary: input.rollingSummary,
    };
  }

  // Stage 1: zero-LLM-cost observation masking on older tool calls/results
  const splitIndexForMask = Math.max(1, activeItems.length - 4);
  let nextMaskedBeforeSeq = input.maskedBeforeSeq;
  const maskedItems = activeItems.map((item, index) => {
    if (index < splitIndexForMask) {
      nextMaskedBeforeSeq = Math.max(nextMaskedBeforeSeq, item.seq);
      return {
        message: maskSingleMessage(item.message),
        seq: item.seq,
      };
    }
    return item;
  });

  const tokensAfterMask = estimateTotal(maskedItems);
  if (tokensAfterMask <= maskTarget) {
    return {
      compactionMode: SchedulerTraceCompactionMode.MASK,
      estimatedPromptTokens: tokensAfterMask,
      messages: maskedItems.map((item) => item.message),
      nextCompactedBeforeSeq: input.compactedBeforeSeq,
      nextMaskedBeforeSeq,
      nextRollingSummary: input.rollingSummary,
    };
  }

  // Stage 2: incremental rolling summary, keeping recent tail intact
  let recentTokens = 0;
  let keepFromIndex = maskedItems.length - 1;
  for (let index = maskedItems.length - 1; index >= 0; index -= 1) {
    const item = maskedItems[index];
    if (!item) continue;
    const itemTokens = estimateMessageTokens(item.message);
    if (recentTokens + itemTokens > keepRecentBudget && index < maskedItems.length - 1) {
      break;
    }
    recentTokens += itemTokens;
    keepFromIndex = index;
  }

  // Keep user-turn boundary clean so we don't slice mid tool-call/tool-result pair
  while (keepFromIndex > 0 && maskedItems[keepFromIndex]?.message.role === "toolResult") {
    keepFromIndex -= 1;
  }

  if (keepFromIndex <= 0) {
    return {
      compactionMode: SchedulerTraceCompactionMode.MASK,
      estimatedPromptTokens: tokensAfterMask,
      messages: maskedItems.map((item) => item.message),
      nextCompactedBeforeSeq: input.compactedBeforeSeq,
      nextMaskedBeforeSeq,
      nextRollingSummary: input.rollingSummary,
    };
  }

  const toArchive = maskedItems.slice(0, keepFromIndex);
  const kept = maskedItems.slice(keepFromIndex);
  const transcript = formatMessagesForSummary(toArchive);
  const nextRollingSummary = (await input.summarize(input.rollingSummary, transcript)).trim();
  const nextCompactedBeforeSeq = toArchive.at(-1)?.seq ?? input.compactedBeforeSeq;
  const finalTokens = estimateTotal(kept) + estimateTextTokens(nextRollingSummary);

  return {
    compactionMode: SchedulerTraceCompactionMode.SUMMARY,
    estimatedPromptTokens: finalTokens,
    messages: kept.map((item) => item.message),
    nextCompactedBeforeSeq,
    nextMaskedBeforeSeq: Math.max(nextMaskedBeforeSeq, nextCompactedBeforeSeq),
    nextRollingSummary,
  };
}
