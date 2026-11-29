import {
  clampSandboxHeight,
  type GenerativeUiNode,
  type GenerativeUiStateMap,
  parseInitialState,
  parseRenderUiData,
} from "@pi-harness/agent-runtime/generative-ui";
import { isPlainObject } from "es-toolkit";
import { Allow, parse as parsePartialJson } from "partial-json";

export interface StreamingRenderUiArgs {
  description?: string;
  initialState?: GenerativeUiStateMap;
  root?: GenerativeUiNode;
  title?: string;
}

export interface StreamingSandboxUiArgs {
  css?: string;
  cssComplete: boolean;
  html?: string;
  htmlComplete: boolean;
  initialHeight: number;
  jsExpressions?: readonly string[];
  jsExpressionsComplete: boolean;
  jsFunctions?: string;
  jsFunctionsComplete: boolean;
  placeholderMessages?: readonly string[];
  title?: string;
}

interface TopLevelJsonClosureState {
  closedArrayItemCounts: ReadonlyMap<string, number>;
  closedFields: ReadonlySet<string>;
}

function skipWhitespace(source: string, index: number): number {
  let cursor = index;
  while (cursor < source.length && /\s/.test(source.charAt(cursor))) cursor += 1;
  return cursor;
}

/**
 * 扫描并解析 JSON 字符串字面量（从起始引号 `"` 开始），返回闭合引号后的位置与解码值；
 * 若字符串尚未遇到非转义闭合引号，则返回 null。
 */
function readClosedJsonString(
  source: string,
  startIndex: number,
): { nextIndex: number; value: string } | null {
  if (source.charAt(startIndex) !== '"') return null;
  let cursor = startIndex + 1;
  let escaped = false;
  while (cursor < source.length) {
    const ch = source.charAt(cursor);
    if (escaped) {
      escaped = false;
      cursor += 1;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      cursor += 1;
      continue;
    }
    if (ch === '"') {
      const raw = source.slice(startIndex, cursor + 1);
      try {
        return { nextIndex: cursor + 1, value: JSON.parse(raw) as string };
      } catch {
        return null;
      }
    }
    cursor += 1;
  }
  return null;
}

/**
 * 按 JSON 语法严格扫描顶层对象的已闭合字段，不依赖属性输出顺序：
 * - 字符串字段：仅在遇到非转义闭合引号 `"` 后视为闭合；
 * - 数组字段：仅在遇到配对闭合 `]` 后视为闭合，同时统计其中已完整闭合的元素数；
 * - 对象字段：仅在遇到配对闭合 `}` 后视为闭合；
 * - 标量字段（number/boolean/null）：在遇到 `,` 或 `}` 分隔符后视为闭合。
 */
function scanTopLevelJsonClosure(source: string): TopLevelJsonClosureState {
  const closedFields = new Set<string>();
  const closedArrayItemCounts = new Map<string, number>();

  let cursor = skipWhitespace(source, 0);
  if (source.charAt(cursor) !== "{") {
    return { closedArrayItemCounts, closedFields };
  }
  cursor += 1;

  while (cursor < source.length) {
    cursor = skipWhitespace(source, cursor);
    if (cursor >= source.length || source.charAt(cursor) === "}") break;
    if (source.charAt(cursor) === ",") {
      cursor += 1;
      continue;
    }

    const keyToken = readClosedJsonString(source, cursor);
    if (!keyToken) break;
    const key = keyToken.value;
    cursor = skipWhitespace(source, keyToken.nextIndex);
    if (source.charAt(cursor) !== ":") break;
    cursor = skipWhitespace(source, cursor + 1);
    if (cursor >= source.length) break;

    const valueChar = source.charAt(cursor);
    if (valueChar === '"') {
      const strToken = readClosedJsonString(source, cursor);
      if (!strToken) break;
      closedFields.add(key);
      cursor = strToken.nextIndex;
      continue;
    }

    if (valueChar === "[") {
      let depth = 1;
      let itemCount = 0;
      cursor += 1;
      while (cursor < source.length && depth > 0) {
        cursor = skipWhitespace(source, cursor);
        if (cursor >= source.length) break;
        const ch = source.charAt(cursor);
        if (ch === "]") {
          depth -= 1;
          cursor += 1;
          if (depth === 0) closedFields.add(key);
          continue;
        }
        if (ch === ",") {
          cursor += 1;
          continue;
        }
        if (ch === '"') {
          const itemStr = readClosedJsonString(source, cursor);
          if (!itemStr) {
            cursor = source.length;
            break;
          }
          if (depth === 1) itemCount += 1;
          cursor = itemStr.nextIndex;
          continue;
        }
        if (ch === "[" || ch === "{") {
          depth += 1;
          cursor += 1;
          continue;
        }
        if (ch === "}") {
          depth -= 1;
          if (depth === 1) itemCount += 1;
          cursor += 1;
          continue;
        }
        // 标量元素，扫描到 `,` 或 `]` 确认闭合
        while (cursor < source.length && !/[\s,\]]/.test(source.charAt(cursor))) {
          cursor += 1;
        }
        const delimiterPos = skipWhitespace(source, cursor);
        if (
          depth === 1 &&
          delimiterPos < source.length &&
          (source.charAt(delimiterPos) === "," || source.charAt(delimiterPos) === "]")
        ) {
          itemCount += 1;
        }
        cursor = delimiterPos;
      }
      closedArrayItemCounts.set(key, itemCount);
      continue;
    }

    if (valueChar === "{") {
      let depth = 1;
      cursor += 1;
      while (cursor < source.length && depth > 0) {
        const ch = source.charAt(cursor);
        if (ch === '"') {
          const nestedStr = readClosedJsonString(source, cursor);
          if (!nestedStr) {
            cursor = source.length;
            break;
          }
          cursor = nestedStr.nextIndex;
          continue;
        }
        if (ch === "{") depth += 1;
        else if (ch === "}") {
          depth -= 1;
          if (depth === 0) closedFields.add(key);
        }
        cursor += 1;
      }
      continue;
    }

    // 顶层标量（number / boolean / null）：必须遇到后续 `,` 或 `}` 才确认值已完整输出
    while (cursor < source.length && !/[\s,}]/.test(source.charAt(cursor))) {
      cursor += 1;
    }
    const delimiterPos = skipWhitespace(source, cursor);
    if (
      delimiterPos < source.length &&
      (source.charAt(delimiterPos) === "," || source.charAt(delimiterPos) === "}")
    ) {
      closedFields.add(key);
    }
    cursor = delimiterPos;
  }

  return { closedArrayItemCounts, closedFields };
}

function parseJsonBestEffort(source: string): { isComplete: boolean; value: unknown } | null {
  const trimmed = source.trim();
  if (!trimmed) return null;
  try {
    return { isComplete: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    try {
      return { isComplete: false, value: parsePartialJson(trimmed, Allow.ALL) as unknown };
    } catch {
      return null;
    }
  }
}

export function parseStreamingRenderUiArgs(argsText: string): StreamingRenderUiArgs {
  const parsed = parseJsonBestEffort(argsText);
  if (!parsed || !isPlainObject(parsed.value)) return {};

  const fullOrPartial = parseRenderUiData(parsed.value, true);
  if (fullOrPartial) return fullOrPartial;

  const title =
    typeof parsed.value.title === "string" && parsed.value.title.length > 0
      ? parsed.value.title
      : undefined;
  const description =
    typeof parsed.value.description === "string" && parsed.value.description.length > 0
      ? parsed.value.description
      : undefined;
  const initialState = parseInitialState(parsed.value.initialState);
  return {
    ...(description === undefined ? {} : { description }),
    ...(initialState === undefined ? {} : { initialState }),
    ...(title === undefined ? {} : { title }),
  };
}

export function parseStreamingSandboxUiArgs(argsText: string): StreamingSandboxUiArgs {
  const parsed = parseJsonBestEffort(argsText);
  if (!parsed || !isPlainObject(parsed.value)) {
    return {
      cssComplete: false,
      htmlComplete: false,
      initialHeight: clampSandboxHeight(undefined),
      jsExpressionsComplete: false,
      jsFunctionsComplete: false,
    };
  }

  const record = parsed.value;
  const { closedArrayItemCounts, closedFields } = scanTopLevelJsonClosure(argsText);

  const title =
    typeof record.title === "string" && record.title.length > 0 ? record.title : undefined;
  const css = typeof record.css === "string" && record.css.length > 0 ? record.css : undefined;
  const html = typeof record.html === "string" && record.html.length > 0 ? record.html : undefined;
  const jsFunctions =
    typeof record.jsFunctions === "string" && record.jsFunctions.length > 0
      ? record.jsFunctions
      : undefined;

  const closedPlaceholderCount = parsed.isComplete
    ? Number.POSITIVE_INFINITY
    : (closedArrayItemCounts.get("placeholderMessages") ?? 0);
  const placeholderMessages = Array.isArray(record.placeholderMessages)
    ? record.placeholderMessages
        .slice(0, closedPlaceholderCount)
        .filter((item): item is string => typeof item === "string" && item.length > 0)
    : undefined;

  // 仅保留在 JSON 语法上已经闭合的表达式字符串，防止将半截未闭合的 JS 交给沙箱执行。
  const closedJsExprCount = parsed.isComplete
    ? Number.POSITIVE_INFINITY
    : (closedArrayItemCounts.get("jsExpressions") ?? 0);
  const jsExpressions = Array.isArray(record.jsExpressions)
    ? record.jsExpressions
        .slice(0, closedJsExprCount)
        .filter((item): item is string => typeof item === "string" && item.length > 0)
    : undefined;

  // 按 JSON 语法本身判断各字段是否真正闭合，不依赖字段顺序：
  // - 若模型乱序先输出 html 再输出 css，在 css 真正闭合（或整段 JSON 闭合且确实无 css）前 cssComplete 保持 false；
  // - 若模型乱序先输出 jsFunctions 再输出 html，在 html 真正闭合前 htmlComplete 保持 false。
  const cssComplete = closedFields.has("css") || (parsed.isComplete && !("css" in record));
  const htmlComplete = Boolean(html) && closedFields.has("html");
  const jsFunctionsComplete = Boolean(jsFunctions) && closedFields.has("jsFunctions");
  const jsExpressionsComplete = Boolean(jsExpressions?.length) && closedFields.has("jsExpressions");

  return {
    ...(css === undefined ? {} : { css }),
    cssComplete,
    ...(html === undefined ? {} : { html }),
    htmlComplete,
    initialHeight: clampSandboxHeight(record.initialHeight),
    ...(jsExpressions?.length ? { jsExpressions } : {}),
    jsExpressionsComplete,
    ...(jsFunctions === undefined ? {} : { jsFunctions }),
    jsFunctionsComplete,
    ...(placeholderMessages?.length ? { placeholderMessages } : {}),
    ...(title === undefined ? {} : { title }),
  };
}
