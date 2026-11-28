import { type HarnessEvent, HarnessEventType } from "@pi-harness/agent-runtime";
import { isPlainObject } from "es-toolkit";

const COMPACT_TOOL_RESULT_MAX_CHARS = 1_200;
const COMPACT_TOOL_RESULT_HEAD_CHARS = 900;
const COMPACT_TOOL_RESULT_TAIL_CHARS = 300;
const COMPACT_TOOL_ARG_MAX_CHARS = 1_000;
const COMPACT_USER_TEXT_MAX_CHARS = 4_000;

const IGNORED_TEXT_DATA_KEYS = new Set(["thinkingSignature", "usage", "cost"]);

function clipMiddle(value: string, maxChars: number, headChars: number, tailChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, headChars)}\n...[truncated ${value.length - headChars - tailChars} chars; call read_event for full output]...\n${value.slice(-tailChars)}`;
}

function compactToolArguments(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > COMPACT_TOOL_ARG_MAX_CHARS
      ? `${value.slice(0, COMPACT_TOOL_ARG_MAX_CHARS)}...[truncated]`
      : value;
  }
  if (Array.isArray(value)) return value.map(compactToolArguments);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, compactToolArguments(item)]),
  );
}

// 去除图片、加密思考签名和用量统计等无关字段，供 read_event 单条详查使用。
export function textData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(textData).filter((item) => item !== undefined);
  if (!isPlainObject(value)) return value;
  if (value.type === "image" || value.type === "image_url") return undefined;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (IGNORED_TEXT_DATA_KEYS.has(key)) return [];
      const projected = textData(item);
      return projected === undefined ? [] : [[key, projected]];
    }),
  );
}

// 为 read_run 列表页生成高信噪比紧凑事件投影：去掉 thinking 块与冗余元信息，长工具输出保留首尾摘要（需完整内容时可调用 read_event）。
export function compactRunEventData(value: unknown): unknown {
  if (!isPlainObject(value)) return textData(value);
  const role = value.role;
  if (role === "user") {
    const content = value.content;
    if (typeof content === "string") {
      return {
        content:
          content.length > COMPACT_USER_TEXT_MAX_CHARS
            ? `${content.slice(0, COMPACT_USER_TEXT_MAX_CHARS)}...[truncated]`
            : content,
        role,
      };
    }
    if (Array.isArray(content)) {
      const texts = content
        .flatMap((part) =>
          isPlainObject(part) && part.type === "text" && typeof part.text === "string"
            ? [part.text]
            : [],
        )
        .join("\n");
      return {
        content:
          texts.length > COMPACT_USER_TEXT_MAX_CHARS
            ? `${texts.slice(0, COMPACT_USER_TEXT_MAX_CHARS)}...[truncated]`
            : texts,
        role,
      };
    }
    return { content: textData(content), role };
  }
  if (role === "assistant" && Array.isArray(value.content)) {
    const compactBlocks = value.content.flatMap((part) => {
      if (!isPlainObject(part)) return [];
      if (part.type === "thinking" || part.type === "image" || part.type === "image_url") return [];
      if (part.type === "text" && typeof part.text === "string") {
        const trimmed = part.text.trim();
        return trimmed ? [{ text: trimmed, type: "text" }] : [];
      }
      if (part.type === "toolCall" && typeof part.name === "string") {
        return [
          {
            arguments: compactToolArguments(part.arguments),
            name: part.name,
            type: "toolCall",
          },
        ];
      }
      return [textData(part)];
    });
    return {
      content: compactBlocks,
      ...(typeof value.errorMessage === "string" && value.errorMessage
        ? { errorMessage: value.errorMessage }
        : {}),
      role,
      ...(typeof value.stopReason === "string" &&
      value.stopReason !== "stop" &&
      value.stopReason !== "toolUse"
        ? { stopReason: value.stopReason }
        : {}),
    };
  }
  if (role === "toolResult" && Array.isArray(value.content)) {
    const text = value.content
      .flatMap((part) =>
        isPlainObject(part) && part.type === "text" && typeof part.text === "string"
          ? [part.text]
          : [],
      )
      .join("\n");
    return {
      isError: Boolean(value.isError),
      output: clipMiddle(
        text,
        COMPACT_TOOL_RESULT_MAX_CHARS,
        COMPACT_TOOL_RESULT_HEAD_CHARS,
        COMPACT_TOOL_RESULT_TAIL_CHARS,
      ),
      role,
      toolName: typeof value.toolName === "string" ? value.toolName : "unknown",
    };
  }
  return textData(value);
}

// Dreaming 仅需读取的持久化事件类型：message.completed 已完整包含工具调用与工具结果，跳过重复的 tool.* 和巨大的 context.usage_snapshot。
export const DREAMING_LOAD_EVENT_TYPES: ReadonlySet<string> = new Set<string>([
  HarnessEventType.RUN_STARTED,
  HarnessEventType.MESSAGE_COMPLETED,
  HarnessEventType.RUN_COMPLETED,
  HarnessEventType.RUN_FAILED,
  HarnessEventType.RUN_ABORTED,
]);

// 选择指定 Run 的高信噪比对话与终态事件，排除重复的 tool.* 过程事件与运行时系统提示。
export function selectRunEvents(events: readonly HarnessEvent[], runId: string): HarnessEvent[] {
  const types = new Set<string>([
    HarnessEventType.MESSAGE_COMPLETED,
    HarnessEventType.RUN_COMPLETED,
    HarnessEventType.RUN_FAILED,
    HarnessEventType.RUN_ABORTED,
  ]);
  const selected = events.filter((event) => event.runId === runId && types.has(event.type));
  const started = events.filter(
    (event) => event.runId === runId && event.type === HarnessEventType.RUN_STARTED,
  );
  const terminal = selected.filter((event) =>
    [
      HarnessEventType.RUN_COMPLETED,
      HarnessEventType.RUN_FAILED,
      HarnessEventType.RUN_ABORTED,
    ].some((type) => type === event.type),
  );
  const start = started[0];
  const end = terminal[0];
  if (started.length !== 1 || terminal.length !== 1 || !start || !end || end.seq <= start.seq) {
    throw new Error("Dreaming run must have one start and one terminal event");
  }
  return selected.filter((event) => event.seq >= start.seq && event.seq <= end.seq);
}
