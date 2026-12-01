"use client";

import { TrendChip } from "@agile-avocation/ui-pro";
import {
  Button,
  Card,
  Chip,
  Input,
  Label,
  ListBox,
  Select,
  Separator,
  Switch,
  Table,
  Tabs,
  TextArea,
  TextField,
  toast,
} from "@heroui/react";
import {
  type GenerativeUiAction,
  GenerativeUiActionType,
  type GenerativeUiNode,
  GenerativeUiNodeType,
  type GenerativeUiStateMap,
  type GenerativeUiStateValue,
  type GenerativeUiTone,
} from "@pi-harness/agent-runtime/generative-ui";
import { useState } from "react";
import { cn } from "../../../shared/utils/cn";
import { AssistantMarkdown } from "../assistant-markdown";
import { GenerativeUiChart } from "./generative-ui-chart";
import { getCachedGenerativeUiTab, setCachedGenerativeUiTab } from "./generative-ui-state-cache";
import { interpolateGenerativeUiTemplate } from "./interpolate-template";

export interface GenerativeUiRenderContext {
  cacheKey?: string;
  isInsideSurface: boolean;
  isStreaming: boolean;
  onSendPrompt?: (prompt: string) => Promise<void>;
  onStateChange: (fieldKey: string, value: GenerativeUiStateValue) => void;
  state: GenerativeUiStateMap;
}

const GAP_CLASS_MAP = {
  lg: "gap-4",
  md: "gap-3",
  sm: "gap-2",
} as const;

const ALIGN_CLASS_MAP = {
  center: "items-center",
  end: "items-end",
  start: "items-start",
  stretch: "items-stretch",
} as const;

const GRID_COLUMNS_CLASS_MAP = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
} as const;

function mapToneToChipColor(
  tone?: GenerativeUiTone,
): "accent" | "danger" | "default" | "success" | "warning" {
  switch (tone) {
    case "accent":
    case "danger":
    case "success":
    case "warning":
      return tone;
    default:
      return "default";
  }
}

function GenerativeUiTabsNode({
  context,
  node,
}: {
  context: GenerativeUiRenderContext;
  node: Extract<GenerativeUiNode, { type: typeof GenerativeUiNodeType.TABS }>;
}) {
  const uniqueTabs = node.tabs.map((tab, index) => {
    const isDuplicate = node.tabs.findIndex((item) => item.id === tab.id) !== index;
    return isDuplicate ? { ...tab, id: `${tab.id}-${index}` } : tab;
  });
  const firstTabId = uniqueTabs[0]?.id ?? "";
  const tabCacheId = node.id ?? uniqueTabs.map((tab) => tab.id).join("|");
  const initialTab =
    node.defaultTab && uniqueTabs.some((tab) => tab.id === node.defaultTab)
      ? node.defaultTab
      : firstTabId;
  const [selectedKey, setSelectedKey] = useState(() => {
    const cachedTab = context.cacheKey
      ? getCachedGenerativeUiTab(context.cacheKey, tabCacheId)
      : undefined;
    return cachedTab && uniqueTabs.some((tab) => tab.id === cachedTab) ? cachedTab : initialTab;
  });
  const effectiveKey = uniqueTabs.some((tab) => tab.id === selectedKey) ? selectedKey : firstTabId;
  const activeTab = uniqueTabs.find((tab) => tab.id === effectiveKey) ?? uniqueTabs[0];

  if (uniqueTabs.length === 0 || !activeTab) return null;

  // 将 Tab 面板内容渲染在 Tabs 的 CollectionBuilder 之外，防止内嵌 Table/Select/Tabs
  // 继承父级 CollectionDocumentContext 导致 React Aria 集合状态冲突。
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <Tabs
        className="w-full"
        selectedKey={effectiveKey}
        variant="secondary"
        onSelectionChange={(key) => {
          if (typeof key === "string") {
            setSelectedKey(key);
            if (context.cacheKey) setCachedGenerativeUiTab(context.cacheKey, tabCacheId, key);
          }
        }}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label="视图选项卡">
            {uniqueTabs.map((tab) => (
              <Tabs.Tab id={tab.id} key={tab.id}>
                {interpolateGenerativeUiTemplate(tab.label, context.state)}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
      <div className="flex min-w-0 flex-col gap-3" role="tabpanel">
        {activeTab.children.map((child, index) => (
          <GenerativeUiNodeRenderer
            context={context}
            key={child.id ?? `${activeTab.id}-child-${index}`}
            node={child}
          />
        ))}
      </div>
    </div>
  );
}

function GenerativeUiButtonNode({
  context,
  node,
}: {
  context: GenerativeUiRenderContext;
  node: Extract<GenerativeUiNode, { type: typeof GenerativeUiNodeType.BUTTON }>;
}) {
  const [isPending, setIsPending] = useState(false);

  const handleAction = async (action: GenerativeUiAction) => {
    if (action.type === GenerativeUiActionType.SET_STATE) {
      context.onStateChange(action.fieldKey, action.value);
      return;
    }

    if (action.type === GenerativeUiActionType.COPY) {
      const resolvedText = interpolateGenerativeUiTemplate(action.text, context.state, false);
      try {
        await navigator.clipboard.writeText(resolvedText);
        toast.success("已复制到剪贴板");
      } catch {
        toast.danger("复制失败，请检查剪贴板权限");
      }
      return;
    }

    if (!context.onSendPrompt) {
      toast.danger("当前视图不支持发送对话操作");
      return;
    }
    const resolvedPrompt = interpolateGenerativeUiTemplate(
      action.prompt,
      context.state,
      false,
    ).trim();
    if (!resolvedPrompt) return;
    setIsPending(true);
    try {
      await context.onSendPrompt(resolvedPrompt);
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "发送操作失败");
    } finally {
      setIsPending(false);
    }
  };

  return (
    <Button
      isDisabled={context.isStreaming && node.action.type === GenerativeUiActionType.SEND_PROMPT}
      isPending={isPending}
      size="sm"
      variant={node.variant ?? "primary"}
      onPress={() => {
        void handleAction(node.action);
      }}
    >
      {interpolateGenerativeUiTemplate(node.label, context.state)}
    </Button>
  );
}

export function GenerativeUiNodeRenderer({
  context,
  node,
}: {
  context: GenerativeUiRenderContext;
  node: GenerativeUiNode;
}) {
  switch (node.type) {
    case GenerativeUiNodeType.STACK: {
      const isHorizontal = node.direction === "horizontal";
      return (
        <div
          className={cn(
            "flex min-w-0",
            isHorizontal ? "flex-row" : "flex-col",
            GAP_CLASS_MAP[node.gap ?? "md"],
            ALIGN_CLASS_MAP[node.align ?? (isHorizontal ? "center" : "stretch")],
            node.wrap ? "flex-wrap" : undefined,
          )}
        >
          {node.children.map((child, index) => (
            <GenerativeUiNodeRenderer
              context={context}
              key={child.id ?? `stack-${index}`}
              node={child}
            />
          ))}
        </div>
      );
    }

    case GenerativeUiNodeType.GRID:
      return (
        <div
          className={cn(
            "grid min-w-0",
            GRID_COLUMNS_CLASS_MAP[node.columns ?? 2],
            GAP_CLASS_MAP[node.gap ?? "md"],
          )}
        >
          {node.children.map((child, index) => (
            <GenerativeUiNodeRenderer
              context={context}
              key={child.id ?? `grid-${index}`}
              node={child}
            />
          ))}
        </div>
      );

    case GenerativeUiNodeType.CARD: {
      const cardTitle = node.title
        ? interpolateGenerativeUiTemplate(node.title, context.state)
        : undefined;
      const cardDescription = node.description
        ? interpolateGenerativeUiTemplate(node.description, context.state)
        : undefined;
      // 遵循 Design Taste：避免 Card 套 Card 产生双重厚重表面，嵌套卡片退为平层分组块。
      if (context.isInsideSurface) {
        return (
          <section className="flex min-w-0 flex-col gap-3 rounded-xl bg-surface p-3.5">
            {cardTitle || cardDescription ? (
              <div className="flex flex-col gap-0.5">
                {cardTitle ? (
                  <h4 className="text-sm font-medium text-foreground">{cardTitle}</h4>
                ) : null}
                {cardDescription ? <p className="text-xs text-muted">{cardDescription}</p> : null}
              </div>
            ) : null}
            <div className="flex min-w-0 flex-col gap-3">
              {node.children.map((child, index) => (
                <GenerativeUiNodeRenderer
                  context={context}
                  key={child.id ?? `card-child-${index}`}
                  node={child}
                />
              ))}
            </div>
            {node.footer?.length ? (
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {node.footer.map((child, index) => (
                  <GenerativeUiNodeRenderer
                    context={context}
                    key={child.id ?? `card-footer-${index}`}
                    node={child}
                  />
                ))}
              </div>
            ) : null}
          </section>
        );
      }

      const innerContext: GenerativeUiRenderContext = { ...context, isInsideSurface: true };
      return (
        <Card className="w-full gap-0 overflow-hidden p-0" variant="secondary">
          {cardTitle || cardDescription ? (
            <Card.Header className="gap-1 px-4 pt-4 pb-2">
              {cardTitle ? (
                <Card.Title className="text-sm font-medium">{cardTitle}</Card.Title>
              ) : null}
              {cardDescription ? <Card.Description>{cardDescription}</Card.Description> : null}
            </Card.Header>
          ) : null}
          <Card.Content className="flex flex-col gap-3 px-4 py-3">
            {node.children.map((child, index) => (
              <GenerativeUiNodeRenderer
                context={innerContext}
                key={child.id ?? `card-root-child-${index}`}
                node={child}
              />
            ))}
          </Card.Content>
          {node.footer?.length ? (
            <Card.Footer className="flex flex-wrap items-center justify-end gap-2 px-4 pt-1 pb-3">
              {node.footer.map((child, index) => (
                <GenerativeUiNodeRenderer
                  context={innerContext}
                  key={child.id ?? `card-root-footer-${index}`}
                  node={child}
                />
              ))}
            </Card.Footer>
          ) : null}
        </Card>
      );
    }

    case GenerativeUiNodeType.TABS:
      return <GenerativeUiTabsNode context={context} node={node} />;

    case GenerativeUiNodeType.DIVIDER:
      return <Separator variant="tertiary" />;

    case GenerativeUiNodeType.TEXT: {
      const resolved = interpolateGenerativeUiTemplate(node.content, context.state);
      if (node.variant === "markdown") {
        return <AssistantMarkdown isStreaming={context.isStreaming}>{resolved}</AssistantMarkdown>;
      }
      if (node.variant === "heading") {
        return <h3 className="text-base font-semibold text-foreground">{resolved}</h3>;
      }
      if (node.variant === "subheading") {
        return <h4 className="text-sm font-medium text-foreground">{resolved}</h4>;
      }
      if (node.variant === "muted") {
        return <p className="text-xs leading-relaxed text-muted">{resolved}</p>;
      }
      return <p className="text-sm leading-relaxed text-foreground">{resolved}</p>;
    }

    case GenerativeUiNodeType.BADGE:
      return (
        <Chip className="w-fit" color={mapToneToChipColor(node.color)} size="sm" variant="soft">
          {interpolateGenerativeUiTemplate(node.label, context.state)}
        </Chip>
      );

    case GenerativeUiNodeType.STAT: {
      const label = interpolateGenerativeUiTemplate(node.label, context.state);
      const value = interpolateGenerativeUiTemplate(node.value, context.state);
      const description = node.description
        ? interpolateGenerativeUiTemplate(node.description, context.state)
        : undefined;
      const change = node.change
        ? interpolateGenerativeUiTemplate(node.change, context.state)
        : undefined;
      return (
        <div
          className={cn(
            "flex min-w-0 flex-col gap-1 rounded-xl p-3.5",
            context.isInsideSurface ? "bg-surface" : "bg-surface-secondary",
          )}
        >
          <span className="truncate text-xs text-muted">{label}</span>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xl font-semibold leading-none tabular-nums text-foreground">
              {value}
            </span>
            {change ? (
              <TrendChip size="sm" trend={node.trend ?? "neutral"} variant="soft">
                {change}
              </TrendChip>
            ) : null}
          </div>
          {description ? (
            <span className="line-clamp-2 text-xs text-muted">{description}</span>
          ) : null}
        </div>
      );
    }

    case GenerativeUiNodeType.LIST:
      return (
        <ul className="flex min-w-0 flex-col divide-y divide-separator-tertiary/50">
          {node.items.map((item, index) => (
            <li
              className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
              key={`${item.title}-${index}`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">
                  {interpolateGenerativeUiTemplate(item.title, context.state)}
                </p>
                {item.description ? (
                  <p className="mt-0.5 text-xs text-muted">
                    {interpolateGenerativeUiTemplate(item.description, context.state)}
                  </p>
                ) : null}
              </div>
              {item.badge ? (
                <Chip
                  className="shrink-0"
                  color={mapToneToChipColor(item.badgeColor)}
                  size="sm"
                  variant="soft"
                >
                  {interpolateGenerativeUiTemplate(item.badge, context.state)}
                </Chip>
              ) : null}
            </li>
          ))}
        </ul>
      );

    case GenerativeUiNodeType.TABLE: {
      const seenColumnKeys = new Set<string>();
      const uniqueColumns = node.columns.filter((column) => {
        if (seenColumnKeys.has(column.key)) return false;
        seenColumnKeys.add(column.key);
        return true;
      });
      if (uniqueColumns.length === 0) return null;
      // 预留最小高度，防止 HeroUI Table 的 React Aria 集合两段式挂载在首帧先塌缩再撑开，引发虚拟列表滚动跳动。
      const estimatedTableMinHeight = node.rows.length > 0 ? 36 + node.rows.length * 40 : undefined;
      return (
        <Table>
          <Table.ScrollContainer
            style={
              estimatedTableMinHeight === undefined
                ? undefined
                : { minHeight: estimatedTableMinHeight }
            }
          >
            <Table.Content aria-label="交互数据表格" className="!mb-0 !border-separate">
              <Table.Header>
                {uniqueColumns.map((column, columnIndex) => (
                  <Table.Column
                    className="!border-0 !px-3 !py-2"
                    id={column.key}
                    isRowHeader={columnIndex === 0}
                    key={column.key}
                  >
                    {column.label}
                  </Table.Column>
                ))}
              </Table.Header>
              <Table.Body>
                {node.rows.map((row, rowIndex) => (
                  <Table.Row id={`row-${rowIndex}`} key={`row-${rowIndex}`}>
                    {uniqueColumns.map((column) => {
                      const cell = row[column.key];
                      const formatted =
                        cell === undefined
                          ? "—"
                          : typeof cell === "boolean"
                            ? cell
                              ? "是"
                              : "否"
                            : typeof cell === "string"
                              ? interpolateGenerativeUiTemplate(cell, context.state)
                              : String(cell);
                      return (
                        <Table.Cell
                          className="!border-x-0 !border-t-0 !border-b !border-separator-tertiary/50 !px-3 !py-2.5 tabular-nums"
                          key={`${rowIndex}-${column.key}`}
                        >
                          {formatted}
                        </Table.Cell>
                      );
                    })}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      );
    }

    case GenerativeUiNodeType.CHART:
      return (
        <GenerativeUiChart
          chartType={node.chartType}
          data={node.data}
          {...(node.title === undefined
            ? {}
            : { title: interpolateGenerativeUiTemplate(node.title, context.state) })}
        />
      );

    case GenerativeUiNodeType.INPUT: {
      const currentValue = context.state[node.fieldKey];
      const stringValue = currentValue === undefined ? "" : String(currentValue);
      const handleChange = (next: string) => {
        if (node.inputType === "number") {
          const parsed = Number(next);
          context.onStateChange(
            node.fieldKey,
            next.trim() !== "" && Number.isFinite(parsed) ? parsed : next,
          );
          return;
        }
        context.onStateChange(node.fieldKey, next);
      };
      return (
        <TextField
          aria-label={node.label ?? node.fieldKey}
          fullWidth
          value={stringValue}
          variant="secondary"
          onChange={handleChange}
        >
          {node.label ? <Label>{node.label}</Label> : null}
          {node.inputType === "textarea" ? (
            <TextArea
              rows={3}
              {...(node.placeholder === undefined ? {} : { placeholder: node.placeholder })}
            />
          ) : (
            <Input
              type={node.inputType === "number" ? "number" : "text"}
              {...(node.placeholder === undefined ? {} : { placeholder: node.placeholder })}
            />
          )}
        </TextField>
      );
    }

    case GenerativeUiNodeType.SELECT: {
      const seenValues = new Set<string>();
      const uniqueOptions = node.options.filter((option) => {
        if (seenValues.has(option.value)) return false;
        seenValues.add(option.value);
        return true;
      });
      if (uniqueOptions.length === 0) return null;
      const currentValue = context.state[node.fieldKey];
      const selectedKey =
        typeof currentValue === "string" && uniqueOptions.some((opt) => opt.value === currentValue)
          ? currentValue
          : null;
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          {node.label ? <Label>{node.label}</Label> : null}
          <Select
            aria-label={node.label ?? node.fieldKey}
            className="w-full min-w-[140px]"
            placeholder={node.placeholder ?? "请选择"}
            selectedKey={selectedKey}
            variant="secondary"
            onSelectionChange={(key) => {
              if (typeof key === "string") context.onStateChange(node.fieldKey, key);
            }}
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {uniqueOptions.map((option) => (
                  <ListBox.Item id={option.value} key={option.value} textValue={option.label}>
                    <Label>{option.label}</Label>
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        </div>
      );
    }

    case GenerativeUiNodeType.SWITCH: {
      const isSelected = Boolean(context.state[node.fieldKey]);
      return (
        <div className="flex min-w-0 items-center justify-between gap-3 py-1">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">{node.label}</p>
            {node.description ? <p className="text-xs text-muted">{node.description}</p> : null}
          </div>
          <Switch
            aria-label={node.label}
            isSelected={isSelected}
            size="sm"
            onChange={(checked) => context.onStateChange(node.fieldKey, checked)}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>
      );
    }

    case GenerativeUiNodeType.BUTTON:
      return <GenerativeUiButtonNode context={context} node={node} />;
  }
}
