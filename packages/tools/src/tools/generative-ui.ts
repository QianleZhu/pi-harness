import type { AgentTool } from "@earendil-works/pi-agent-core";
import { isPlainObject } from "es-toolkit";
import { Type } from "typebox";
import {
  RENDER_SANDBOX_UI_TOOL_DESCRIPTION,
  RENDER_UI_TOOL_DESCRIPTION,
} from "../prompts/generative-ui.js";

export const RenderUiToolName = "render_ui";
export const RenderSandboxUiToolName = "render_sandbox_ui";

export const GenerativeUiNodeType = {
  BADGE: "badge",
  BUTTON: "button",
  CARD: "card",
  CHART: "chart",
  DIVIDER: "divider",
  GRID: "grid",
  INPUT: "input",
  LIST: "list",
  SELECT: "select",
  STACK: "stack",
  STAT: "stat",
  SWITCH: "switch",
  TABLE: "table",
  TABS: "tabs",
  TEXT: "text",
} as const;

export type GenerativeUiNodeType = (typeof GenerativeUiNodeType)[keyof typeof GenerativeUiNodeType];

export const GenerativeUiActionType = {
  COPY: "copy",
  SEND_PROMPT: "send_prompt",
  SET_STATE: "set_state",
} as const;

export type GenerativeUiActionType =
  (typeof GenerativeUiActionType)[keyof typeof GenerativeUiActionType];

export const GenerativeUiTone = {
  ACCENT: "accent",
  DANGER: "danger",
  DEFAULT: "default",
  SUCCESS: "success",
  WARNING: "warning",
} as const;

export type GenerativeUiTone = (typeof GenerativeUiTone)[keyof typeof GenerativeUiTone];

export const GenerativeUiChartType = {
  AREA: "area",
  BAR: "bar",
  LINE: "line",
  PIE: "pie",
} as const;

export type GenerativeUiChartType =
  (typeof GenerativeUiChartType)[keyof typeof GenerativeUiChartType];

export type GenerativeUiStateValue = boolean | number | string;
export type GenerativeUiStateMap = Record<string, GenerativeUiStateValue>;

export type GenerativeUiAction =
  | {
      prompt: string;
      type: typeof GenerativeUiActionType.SEND_PROMPT;
    }
  | {
      fieldKey: string;
      type: typeof GenerativeUiActionType.SET_STATE;
      value: GenerativeUiStateValue;
    }
  | {
      text: string;
      type: typeof GenerativeUiActionType.COPY;
    };

export interface GenerativeUiTabItem {
  children: readonly GenerativeUiNode[];
  id: string;
  label: string;
}

export interface GenerativeUiListItem {
  badge?: string;
  badgeColor?: GenerativeUiTone;
  description?: string;
  title: string;
}

export interface GenerativeUiTableColumn {
  key: string;
  label: string;
}

export interface GenerativeUiChartDatum {
  label: string;
  value: number;
}

export interface GenerativeUiSelectOption {
  label: string;
  value: string;
}

export type GenerativeUiNode =
  | {
      align?: "center" | "end" | "start" | "stretch";
      children: readonly GenerativeUiNode[];
      direction?: "horizontal" | "vertical";
      gap?: "lg" | "md" | "sm";
      id?: string;
      type: typeof GenerativeUiNodeType.STACK;
      wrap?: boolean;
    }
  | {
      children: readonly GenerativeUiNode[];
      columns?: 1 | 2 | 3 | 4;
      gap?: "lg" | "md" | "sm";
      id?: string;
      type: typeof GenerativeUiNodeType.GRID;
    }
  | {
      children: readonly GenerativeUiNode[];
      description?: string;
      footer?: readonly GenerativeUiNode[];
      id?: string;
      title?: string;
      type: typeof GenerativeUiNodeType.CARD;
    }
  | {
      defaultTab?: string;
      id?: string;
      tabs: readonly GenerativeUiTabItem[];
      type: typeof GenerativeUiNodeType.TABS;
    }
  | {
      id?: string;
      type: typeof GenerativeUiNodeType.DIVIDER;
    }
  | {
      content: string;
      id?: string;
      type: typeof GenerativeUiNodeType.TEXT;
      variant?: "body" | "heading" | "markdown" | "muted" | "subheading";
    }
  | {
      color?: GenerativeUiTone;
      id?: string;
      label: string;
      type: typeof GenerativeUiNodeType.BADGE;
    }
  | {
      change?: string;
      description?: string;
      id?: string;
      label: string;
      trend?: "down" | "neutral" | "up";
      type: typeof GenerativeUiNodeType.STAT;
      value: string;
    }
  | {
      id?: string;
      items: readonly GenerativeUiListItem[];
      type: typeof GenerativeUiNodeType.LIST;
    }
  | {
      columns: readonly GenerativeUiTableColumn[];
      id?: string;
      rows: readonly Record<string, GenerativeUiStateValue>[];
      type: typeof GenerativeUiNodeType.TABLE;
    }
  | {
      chartType: GenerativeUiChartType;
      data: readonly GenerativeUiChartDatum[];
      id?: string;
      title?: string;
      type: typeof GenerativeUiNodeType.CHART;
    }
  | {
      fieldKey: string;
      id?: string;
      inputType?: "number" | "text" | "textarea";
      label?: string;
      placeholder?: string;
      type: typeof GenerativeUiNodeType.INPUT;
    }
  | {
      fieldKey: string;
      id?: string;
      label?: string;
      options: readonly GenerativeUiSelectOption[];
      placeholder?: string;
      type: typeof GenerativeUiNodeType.SELECT;
    }
  | {
      description?: string;
      fieldKey: string;
      id?: string;
      label: string;
      type: typeof GenerativeUiNodeType.SWITCH;
    }
  | {
      action: GenerativeUiAction;
      id?: string;
      label: string;
      type: typeof GenerativeUiNodeType.BUTTON;
      variant?: "danger" | "ghost" | "primary" | "secondary" | "tertiary";
    };

export interface RenderUiData {
  description?: string;
  initialState?: GenerativeUiStateMap;
  root: GenerativeUiNode;
  title?: string;
}

export interface RenderSandboxUiData {
  css?: string;
  html: string;
  initialHeight?: number;
  jsExpressions?: readonly string[];
  jsFunctions?: string;
  placeholderMessages?: readonly string[];
  title?: string;
}

export const MAX_GENERATIVE_UI_DEPTH = 8;
export const MAX_GENERATIVE_UI_NODES = 120;
export const DEFAULT_SANDBOX_UI_HEIGHT = 320;
export const MIN_SANDBOX_UI_HEIGHT = 120;
export const MAX_SANDBOX_UI_HEIGHT = 1_200;

const VALID_NODE_TYPES = new Set<string>(Object.values(GenerativeUiNodeType));
const VALID_TONES = new Set<string>(Object.values(GenerativeUiTone));
const VALID_CHART_TYPES = new Set<string>(Object.values(GenerativeUiChartType));

function isStateValue(value: unknown): value is GenerativeUiStateValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseTone(value: unknown): GenerativeUiTone | undefined {
  return typeof value === "string" && VALID_TONES.has(value)
    ? (value as GenerativeUiTone)
    : undefined;
}

function parseAction(value: unknown): GenerativeUiAction | null {
  if (!isPlainObject(value) || typeof value.type !== "string") return null;
  if (value.type === GenerativeUiActionType.SEND_PROMPT && typeof value.prompt === "string") {
    return { prompt: value.prompt, type: GenerativeUiActionType.SEND_PROMPT };
  }
  if (
    value.type === GenerativeUiActionType.SET_STATE &&
    typeof value.fieldKey === "string" &&
    value.fieldKey.length > 0 &&
    isStateValue(value.value)
  ) {
    return {
      fieldKey: value.fieldKey,
      type: GenerativeUiActionType.SET_STATE,
      value: value.value,
    };
  }
  if (value.type === GenerativeUiActionType.COPY && typeof value.text === "string") {
    return { text: value.text, type: GenerativeUiActionType.COPY };
  }
  return null;
}

interface ParseTreeBudget {
  nodeCount: number;
}

function parseNodeArray(
  value: unknown,
  depth: number,
  budget: ParseTreeBudget,
  allowPartial: boolean,
): GenerativeUiNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: GenerativeUiNode[] = [];
  for (const item of value) {
    const parsed = parseGenerativeUiNode(item, depth, budget, allowPartial);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

function parseGenerativeUiNode(
  value: unknown,
  depth: number,
  budget: ParseTreeBudget,
  allowPartial: boolean,
): GenerativeUiNode | null {
  if (
    !isPlainObject(value) ||
    typeof value.type !== "string" ||
    !VALID_NODE_TYPES.has(value.type)
  ) {
    return null;
  }
  if (depth > MAX_GENERATIVE_UI_DEPTH || budget.nodeCount >= MAX_GENERATIVE_UI_NODES) {
    return null;
  }
  budget.nodeCount += 1;
  const id = readOptionalString(value.id);
  const idProp = id === undefined ? {} : { id };

  switch (value.type) {
    case GenerativeUiNodeType.STACK: {
      const children = parseNodeArray(value.children, depth + 1, budget, allowPartial);
      const direction =
        value.direction === "horizontal" || value.direction === "vertical"
          ? value.direction
          : undefined;
      const gap =
        value.gap === "sm" || value.gap === "md" || value.gap === "lg" ? value.gap : undefined;
      const align =
        value.align === "start" ||
        value.align === "center" ||
        value.align === "end" ||
        value.align === "stretch"
          ? value.align
          : undefined;
      return {
        ...idProp,
        ...(align === undefined ? {} : { align }),
        children,
        ...(direction === undefined ? {} : { direction }),
        ...(gap === undefined ? {} : { gap }),
        type: GenerativeUiNodeType.STACK,
        ...(typeof value.wrap === "boolean" ? { wrap: value.wrap } : {}),
      };
    }
    case GenerativeUiNodeType.GRID: {
      const children = parseNodeArray(value.children, depth + 1, budget, allowPartial);
      const columns =
        value.columns === 1 || value.columns === 2 || value.columns === 3 || value.columns === 4
          ? value.columns
          : undefined;
      const gap =
        value.gap === "sm" || value.gap === "md" || value.gap === "lg" ? value.gap : undefined;
      return {
        ...idProp,
        children,
        ...(columns === undefined ? {} : { columns }),
        ...(gap === undefined ? {} : { gap }),
        type: GenerativeUiNodeType.GRID,
      };
    }
    case GenerativeUiNodeType.CARD: {
      const children = parseNodeArray(value.children, depth + 1, budget, allowPartial);
      const footer = parseNodeArray(value.footer, depth + 1, budget, allowPartial);
      const title = readOptionalString(value.title);
      const description = readOptionalString(value.description);
      return {
        ...idProp,
        children,
        ...(description === undefined ? {} : { description }),
        ...(footer.length === 0 ? {} : { footer }),
        ...(title === undefined ? {} : { title }),
        type: GenerativeUiNodeType.CARD,
      };
    }
    case GenerativeUiNodeType.TABS: {
      const tabs: GenerativeUiTabItem[] = [];
      if (Array.isArray(value.tabs)) {
        for (const [index, tab] of value.tabs.entries()) {
          if (!isPlainObject(tab)) continue;
          const label = readOptionalString(tab.label);
          if (!label && !allowPartial) continue;
          const tabId = readOptionalString(tab.id) ?? `tab-${index}`;
          tabs.push({
            children: parseNodeArray(tab.children, depth + 1, budget, allowPartial),
            id: tabId,
            label: label ?? `选项 ${index + 1}`,
          });
        }
      }
      if (tabs.length === 0 && !allowPartial) return null;
      const defaultTab = readOptionalString(value.defaultTab);
      return {
        ...idProp,
        ...(defaultTab === undefined ? {} : { defaultTab }),
        tabs,
        type: GenerativeUiNodeType.TABS,
      };
    }
    case GenerativeUiNodeType.DIVIDER:
      return { ...idProp, type: GenerativeUiNodeType.DIVIDER };
    case GenerativeUiNodeType.TEXT: {
      const content = typeof value.content === "string" ? value.content : "";
      if (!content && !allowPartial) return null;
      const variant =
        value.variant === "heading" ||
        value.variant === "subheading" ||
        value.variant === "body" ||
        value.variant === "muted" ||
        value.variant === "markdown"
          ? value.variant
          : undefined;
      return {
        ...idProp,
        content,
        type: GenerativeUiNodeType.TEXT,
        ...(variant === undefined ? {} : { variant }),
      };
    }
    case GenerativeUiNodeType.BADGE: {
      const label = readOptionalString(value.label);
      if (!label) return null;
      const color = parseTone(value.color);
      return {
        ...idProp,
        ...(color === undefined ? {} : { color }),
        label,
        type: GenerativeUiNodeType.BADGE,
      };
    }
    case GenerativeUiNodeType.STAT: {
      const label = readOptionalString(value.label);
      const statValue =
        typeof value.value === "string" || typeof value.value === "number"
          ? String(value.value)
          : undefined;
      if (!label || statValue === undefined) return null;
      const change = readOptionalString(value.change);
      const description = readOptionalString(value.description);
      const trend =
        value.trend === "up" || value.trend === "down" || value.trend === "neutral"
          ? value.trend
          : undefined;
      return {
        ...idProp,
        ...(change === undefined ? {} : { change }),
        ...(description === undefined ? {} : { description }),
        label,
        ...(trend === undefined ? {} : { trend }),
        type: GenerativeUiNodeType.STAT,
        value: statValue,
      };
    }
    case GenerativeUiNodeType.LIST: {
      const items: GenerativeUiListItem[] = [];
      if (Array.isArray(value.items)) {
        for (const item of value.items) {
          if (!isPlainObject(item)) continue;
          const title = readOptionalString(item.title);
          if (!title) continue;
          const description = readOptionalString(item.description);
          const badge = readOptionalString(item.badge);
          const badgeColor = parseTone(item.badgeColor);
          items.push({
            ...(badge === undefined ? {} : { badge }),
            ...(badgeColor === undefined ? {} : { badgeColor }),
            ...(description === undefined ? {} : { description }),
            title,
          });
        }
      }
      if (items.length === 0 && !allowPartial) return null;
      return { ...idProp, items, type: GenerativeUiNodeType.LIST };
    }
    case GenerativeUiNodeType.TABLE: {
      const columns: GenerativeUiTableColumn[] = [];
      if (Array.isArray(value.columns)) {
        for (const col of value.columns) {
          if (!isPlainObject(col)) continue;
          const key = readOptionalString(col.key);
          const label = readOptionalString(col.label);
          if (key && label) columns.push({ key, label });
        }
      }
      const rows: Record<string, GenerativeUiStateValue>[] = [];
      if (Array.isArray(value.rows)) {
        for (const row of value.rows) {
          if (!isPlainObject(row)) continue;
          const nextRow: Record<string, GenerativeUiStateValue> = {};
          for (const [key, cell] of Object.entries(row)) {
            if (isStateValue(cell)) nextRow[key] = cell;
          }
          rows.push(nextRow);
        }
      }
      if (columns.length === 0 && !allowPartial) return null;
      return { ...idProp, columns, rows, type: GenerativeUiNodeType.TABLE };
    }
    case GenerativeUiNodeType.CHART: {
      const chartType =
        typeof value.chartType === "string" && VALID_CHART_TYPES.has(value.chartType)
          ? (value.chartType as GenerativeUiChartType)
          : GenerativeUiChartType.BAR;
      const data: GenerativeUiChartDatum[] = [];
      if (Array.isArray(value.data)) {
        for (const point of value.data) {
          if (!isPlainObject(point)) continue;
          if (typeof point.label === "string" && typeof point.value === "number") {
            data.push({ label: point.label, value: point.value });
          }
        }
      }
      if (data.length === 0 && !allowPartial) return null;
      const title = readOptionalString(value.title);
      return {
        ...idProp,
        chartType,
        data,
        ...(title === undefined ? {} : { title }),
        type: GenerativeUiNodeType.CHART,
      };
    }
    case GenerativeUiNodeType.INPUT: {
      const fieldKey = readOptionalString(value.fieldKey);
      if (!fieldKey) return null;
      const label = readOptionalString(value.label);
      const placeholder = readOptionalString(value.placeholder);
      const inputType =
        value.inputType === "text" || value.inputType === "number" || value.inputType === "textarea"
          ? value.inputType
          : undefined;
      return {
        ...idProp,
        fieldKey,
        ...(inputType === undefined ? {} : { inputType }),
        ...(label === undefined ? {} : { label }),
        ...(placeholder === undefined ? {} : { placeholder }),
        type: GenerativeUiNodeType.INPUT,
      };
    }
    case GenerativeUiNodeType.SELECT: {
      const fieldKey = readOptionalString(value.fieldKey);
      if (!fieldKey) return null;
      const options: GenerativeUiSelectOption[] = [];
      if (Array.isArray(value.options)) {
        for (const option of value.options) {
          if (!isPlainObject(option)) continue;
          const optionValue = readOptionalString(option.value);
          const optionLabel = readOptionalString(option.label);
          if (optionValue && optionLabel) options.push({ label: optionLabel, value: optionValue });
        }
      }
      if (options.length === 0 && !allowPartial) return null;
      const label = readOptionalString(value.label);
      const placeholder = readOptionalString(value.placeholder);
      return {
        ...idProp,
        fieldKey,
        ...(label === undefined ? {} : { label }),
        options,
        ...(placeholder === undefined ? {} : { placeholder }),
        type: GenerativeUiNodeType.SELECT,
      };
    }
    case GenerativeUiNodeType.SWITCH: {
      const fieldKey = readOptionalString(value.fieldKey);
      const label = readOptionalString(value.label);
      if (!fieldKey || !label) return null;
      const description = readOptionalString(value.description);
      return {
        ...idProp,
        ...(description === undefined ? {} : { description }),
        fieldKey,
        label,
        type: GenerativeUiNodeType.SWITCH,
      };
    }
    case GenerativeUiNodeType.BUTTON: {
      const label = readOptionalString(value.label);
      const action = parseAction(value.action);
      if (!label || (!action && !allowPartial)) return null;
      const variant =
        value.variant === "primary" ||
        value.variant === "secondary" ||
        value.variant === "tertiary" ||
        value.variant === "ghost" ||
        value.variant === "danger"
          ? value.variant
          : undefined;
      return {
        ...idProp,
        action: action ?? { prompt: label, type: GenerativeUiActionType.SEND_PROMPT },
        label,
        type: GenerativeUiNodeType.BUTTON,
        ...(variant === undefined ? {} : { variant }),
      };
    }
    default:
      return null;
  }
}

export function parseInitialState(value: unknown): GenerativeUiStateMap | undefined {
  if (!isPlainObject(value)) return undefined;
  const result: GenerativeUiStateMap = {};
  let hasEntry = false;
  for (const [key, item] of Object.entries(value)) {
    if (isStateValue(item)) {
      result[key] = item;
      hasEntry = true;
    }
  }
  return hasEntry ? result : undefined;
}

export function parseRenderUiData(value: unknown, allowPartial = false): RenderUiData | null {
  if (!isPlainObject(value)) return null;
  const budget: ParseTreeBudget = { nodeCount: 0 };
  const root = parseGenerativeUiNode(value.root, 0, budget, allowPartial);
  if (!root) return null;
  const title = readOptionalString(value.title);
  const description = readOptionalString(value.description);
  const initialState = parseInitialState(value.initialState);
  return {
    ...(description === undefined ? {} : { description }),
    ...(initialState === undefined ? {} : { initialState }),
    root,
    ...(title === undefined ? {} : { title }),
  };
}

export function clampSandboxHeight(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SANDBOX_UI_HEIGHT;
  return Math.round(Math.min(MAX_SANDBOX_UI_HEIGHT, Math.max(MIN_SANDBOX_UI_HEIGHT, value)));
}

export function parseRenderSandboxUiData(value: unknown): RenderSandboxUiData | null {
  if (!isPlainObject(value) || typeof value.html !== "string" || !value.html.trim()) return null;
  const title = readOptionalString(value.title);
  const css = typeof value.css === "string" && value.css.length > 0 ? value.css : undefined;
  const jsFunctions =
    typeof value.jsFunctions === "string" && value.jsFunctions.length > 0
      ? value.jsFunctions
      : undefined;
  const placeholderMessages = Array.isArray(value.placeholderMessages)
    ? value.placeholderMessages.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
    : undefined;
  const jsExpressions = Array.isArray(value.jsExpressions)
    ? value.jsExpressions.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
    : undefined;
  return {
    ...(css === undefined ? {} : { css }),
    html: value.html,
    initialHeight: clampSandboxHeight(value.initialHeight),
    ...(jsExpressions?.length ? { jsExpressions } : {}),
    ...(jsFunctions === undefined ? {} : { jsFunctions }),
    ...(placeholderMessages?.length ? { placeholderMessages } : {}),
    ...(title === undefined ? {} : { title }),
  };
}

/**
 * 面向多模型 Provider 兼容的扁平 Schema（避免部分模型不支持递归 $ref）；
 * 属性顺序按流式消费顺序声明（title -> description -> initialState -> root），
 * 完整递归结构由 parseRenderUiData 在执行期与前端严格校验。
 */
const RenderUiParameters = Type.Object({
  title: Type.Optional(Type.String({ maxLength: 200 })),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  initialState: Type.Optional(
    Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
  ),
  root: Type.Record(Type.String(), Type.Unknown(), {
    description:
      "根组件节点对象，必须包含合法的 type（stack/grid/card/tabs/text/badge/stat/list/table/chart/input/select/switch/button/divider）及对应属性。",
  }),
});

/**
 * 属性声明顺序必须与 RENDER_SANDBOX_UI_TOOL_DESCRIPTION 严格一致，
 * 引导模型按 title -> initialHeight -> placeholderMessages -> css -> html -> jsFunctions -> jsExpressions 顺序输出。
 */
const RenderSandboxUiParameters = Type.Object({
  title: Type.Optional(Type.String({ maxLength: 200 })),
  initialHeight: Type.Optional(
    Type.Integer({
      description: "初始容器预估高度（px，120-1200）。",
      maximum: MAX_SANDBOX_UI_HEIGHT,
      minimum: MIN_SANDBOX_UI_HEIGHT,
    }),
  ),
  placeholderMessages: Type.Optional(
    Type.Array(Type.String({ maxLength: 120 }), {
      description: "生成期间展示的 1-4 条进度提示文案。",
      maxItems: 6,
    }),
  ),
  css: Type.Optional(
    Type.String({
      description: "完整的 CSS 样式（优先于 html 输出，确保流式预览带样式）。",
      maxLength: 100_000,
    }),
  ),
  html: Type.String({
    description: "沙箱内渲染的 HTML 内容（支持外部 CDN script/link）。",
    maxLength: 200_000,
    minLength: 1,
  }),
  jsFunctions: Type.Optional(
    Type.String({
      description: "可复用的 JavaScript 函数定义。",
      maxLength: 100_000,
    }),
  ),
  jsExpressions: Type.Optional(
    Type.Array(Type.String({ maxLength: 50_000 }), {
      description: "DOM 就绪后按顺序执行的初始化与交互绑定表达式列表。",
      maxItems: 32,
    }),
  ),
});

export function createRenderUiTool(): AgentTool<typeof RenderUiParameters, RenderUiData> {
  return {
    description: RENDER_UI_TOOL_DESCRIPTION,
    executionMode: "parallel",
    label: "Render UI",
    name: RenderUiToolName,
    parameters: RenderUiParameters,
    async execute(_toolCallId, input) {
      const parsed = parseRenderUiData(input, false);
      if (!parsed) {
        throw new Error(
          "render_ui 参数无效：root 必须包含合法的预置组件节点树且不超过最大深度或节点上限。",
        );
      }
      const summary = parsed.title ? `已渲染交互界面：${parsed.title}` : "已渲染交互界面。";
      return {
        content: [{ text: summary, type: "text" }],
        details: parsed,
      };
    },
  };
}

export function createRenderSandboxUiTool(): AgentTool<
  typeof RenderSandboxUiParameters,
  RenderSandboxUiData
> {
  return {
    description: RENDER_SANDBOX_UI_TOOL_DESCRIPTION,
    executionMode: "parallel",
    label: "Render Sandbox UI",
    name: RenderSandboxUiToolName,
    parameters: RenderSandboxUiParameters,
    async execute(_toolCallId, input) {
      const parsed = parseRenderSandboxUiData(input);
      if (!parsed) {
        throw new Error("render_sandbox_ui 参数无效：html 不能为空。");
      }
      const summary = parsed.title ? `已渲染沙箱交互界面：${parsed.title}` : "已渲染沙箱交互界面。";
      return {
        content: [{ text: summary, type: "text" }],
        details: parsed,
      };
    },
  };
}
