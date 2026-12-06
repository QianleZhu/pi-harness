"use client";

import { EmptyState } from "@agile-avocation/ui-pro/empty-state";
import {
  ArrowUpRightFromSquare,
  ChartLine,
  CircleExclamation,
  Magnifier,
  Xmark,
} from "@gravity-ui/icons";
import {
  Alert,
  Button,
  Chip,
  Drawer,
  Input,
  ListBox,
  ScrollShadow,
  Select,
  Spinner,
} from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { SchedulerTraceStep, SchedulerTraceTurn } from "../api/scheduler-api";
import {
  schedulerTraceDatesQueryOptions,
  schedulerTraceDayQueryOptions,
} from "../api/scheduler-queries";
import {
  SchedulerTraceStatus,
  SchedulerTraceStepKind,
  SchedulerTraceStepStatus,
} from "../constants/board-task";
import {
  formatClockTime,
  formatDurationCompact,
  formatLocalDateToday,
  formatTokenCountCompact,
} from "../utils/board-format";

const TraceLane = {
  INPUT: "input",
  MODEL: "model",
  TOOLS: "tools",
} as const;
type TraceLane = (typeof TraceLane)[keyof typeof TraceLane];

const TRACE_LANE_ORDER: readonly TraceLane[] = [TraceLane.INPUT, TraceLane.MODEL, TraceLane.TOOLS];

const TRACE_LANE_LABELS: Record<TraceLane, string> = {
  [TraceLane.INPUT]: "输入",
  [TraceLane.MODEL]: "模型",
  [TraceLane.TOOLS]: "工具",
};

const TRACE_CHIP_BASE =
  "h-4! min-h-4! rounded-sm! px-1.5 text-[10px]! leading-none font-semibold tracking-wide";

const STEP_KIND_META: Record<
  SchedulerTraceStepKind,
  { chipClassName: string; label: string; lane: TraceLane; timelineClassName: string }
> = {
  [SchedulerTraceStepKind.INPUT]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:var(--accent-soft)] [--chip-fg:var(--accent-soft-foreground)]`,
    label: "INPUT",
    lane: TraceLane.INPUT,
    timelineClassName: "bg-accent/75",
  },
  [SchedulerTraceStepKind.MEMORY_LOAD]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:var(--success-soft)] [--chip-fg:var(--success-soft-foreground)]`,
    label: "MEMORY",
    lane: TraceLane.INPUT,
    timelineClassName: "bg-success/65",
  },
  [SchedulerTraceStepKind.COMPACTION]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:var(--success-soft)] [--chip-fg:var(--success-soft-foreground)]`,
    label: "COMPACT",
    lane: TraceLane.INPUT,
    timelineClassName: "bg-success/65",
  },
  [SchedulerTraceStepKind.MODEL_CALL]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:color-mix(in_oklab,oklch(0.55_0.16_305)_16%,transparent)] [--chip-fg:oklch(0.46_0.14_305)]`,
    label: "MODEL",
    lane: TraceLane.MODEL,
    timelineClassName: "bg-[oklch(0.55_0.16_305)]/65",
  },
  [SchedulerTraceStepKind.IM_REPLY]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:var(--success-soft)] [--chip-fg:var(--success-soft-foreground)]`,
    label: "REPLY",
    lane: TraceLane.MODEL,
    timelineClassName: "bg-success/65",
  },
  [SchedulerTraceStepKind.TOOL_CALL]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:color-mix(in_oklab,var(--warning)_10%,transparent)] [--chip-fg:oklch(0.68_0.16_55)]`,
    label: "TOOL",
    lane: TraceLane.TOOLS,
    timelineClassName: "bg-warning/60",
  },
  [SchedulerTraceStepKind.ROUTE_DECISION]: {
    chipClassName: `${TRACE_CHIP_BASE} [--chip-bg:var(--warning-soft)] [--chip-fg:var(--warning-soft-foreground)]`,
    label: "ROUTE",
    lane: TraceLane.TOOLS,
    timelineClassName: "bg-warning/75",
  },
};

interface FlattenedTraceItem {
  id: string;
  lane: TraceLane;
  preview: string;
  searchText: string;
  step: SchedulerTraceStep;
  turn: SchedulerTraceTurn;
  turnNumber: number;
}

function summarizeStepDetail(step: SchedulerTraceStep): string {
  if (!step.detail) return "";
  const entries = Object.entries(step.detail)
    .slice(0, 3)
    .map(([key, value]) => {
      if (typeof value === "string") return `${key}=${value}`;
      if (typeof value === "number" || typeof value === "boolean") return `${key}=${String(value)}`;
      if (Array.isArray(value)) return `${key}=[${value.length}]`;
      return key;
    });
  return entries.join(" · ");
}

function StepDetailContent({
  item,
  onClose,
  onOpenTask,
}: {
  item: FlattenedTraceItem;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { step, turn, turnNumber } = item;
  const meta = STEP_KIND_META[step.kind];

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-separator/70 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Chip className={meta.chipClassName} size="sm" variant="soft">
            {meta.label}
          </Chip>
          <span className="truncate text-xs font-semibold text-foreground">{step.label}</span>
          <Chip
            className="h-4 min-h-4 px-1.5 text-[10px]"
            color={step.status === SchedulerTraceStepStatus.ERROR ? "danger" : "success"}
            size="sm"
            variant="soft"
          >
            {step.status === SchedulerTraceStepStatus.ERROR ? "ERROR" : "OK"}
          </Chip>
        </div>
        <Button
          isIconOnly
          aria-label="关闭轨迹详情"
          className="size-7 min-w-7 shrink-0"
          size="sm"
          variant="ghost"
          onPress={onClose}
        >
          <Xmark aria-hidden className="size-4" />
        </Button>
      </header>

      <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
        <div className="flex flex-col gap-4 p-3.5 text-xs">
          <section className="flex flex-col gap-1.5">
            <h4 className="font-medium text-muted">轮次概览</h4>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-xl bg-surface-secondary/70 p-2.5">
              <dt className="text-muted">Turn</dt>
              <dd className="truncate font-mono text-foreground">
                #{turnNumber} · {turn.turnId.slice(0, 8)}
              </dd>
              <dt className="text-muted">时间</dt>
              <dd className="tabular-nums text-foreground">
                {formatClockTime(step.startedAt)} · {formatDurationCompact(step.durationMs)}
              </dd>
              <dt className="text-muted">模型</dt>
              <dd className="truncate font-mono text-foreground">
                {turn.providerId}/{turn.modelId}
                {turn.thinkingLevel ? ` (${turn.thinkingLevel})` : ""}
              </dd>
              <dt className="text-muted">Tokens</dt>
              <dd className="tabular-nums text-foreground">
                总计 {formatTokenCountCompact(turn.usage.totalTokens)}（输入{" "}
                {formatTokenCountCompact(turn.usage.inputTokens)} / 输出{" "}
                {formatTokenCountCompact(turn.usage.outputTokens)}
                {turn.usage.cacheReadTokens > 0
                  ? ` / 缓存 ${formatTokenCountCompact(turn.usage.cacheReadTokens)}`
                  : ""}
                ）
              </dd>
              <dt className="text-muted">分段</dt>
              <dd className="truncate font-mono text-foreground">{turn.segmentId}</dd>
            </dl>
          </section>

          {turn.error ? (
            <Alert status="danger">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{turn.error.code ?? "轮次异常"}</Alert.Title>
                <Alert.Description>{turn.error.message}</Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          <section className="flex flex-col gap-1.5">
            <h4 className="font-medium text-muted">上下文快照</h4>
            <div className="flex flex-wrap gap-1.5 rounded-xl bg-surface-secondary/70 p-2.5">
              <Chip className="h-5 min-h-5 text-[11px]" size="sm" variant="soft">
                任务摘要 {turn.contextSnapshot.compactTaskCount}
              </Chip>
              <Chip className="h-5 min-h-5 text-[11px]" size="sm" variant="soft">
                工作区 {turn.contextSnapshot.workspaceCount}
              </Chip>
              <Chip className="h-5 min-h-5 text-[11px]" size="sm" variant="soft">
                压缩：{turn.contextSnapshot.compaction}
              </Chip>
              {turn.contextSnapshot.didSplitContext ? (
                <Chip className="h-5 min-h-5 text-[11px]" color="warning" size="sm" variant="soft">
                  已切段
                </Chip>
              ) : null}
              {turn.contextSnapshot.estimatedPromptTokens !== undefined ? (
                <Chip className="h-5 min-h-5 text-[11px] tabular-nums" size="sm" variant="soft">
                  估算 Prompt {formatTokenCountCompact(turn.contextSnapshot.estimatedPromptTokens)}
                </Chip>
              ) : null}
            </div>
            {turn.contextSnapshot.loadedMemorySources.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {turn.contextSnapshot.loadedMemorySources.map((source) => (
                  <Chip
                    className="h-5 min-h-5 font-mono text-[10px]"
                    key={source}
                    size="sm"
                    variant="soft"
                  >
                    {source}
                  </Chip>
                ))}
              </div>
            ) : null}
          </section>

          {turn.dispatchedTasks.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h4 className="font-medium text-muted">派发任务</h4>
              <ul className="flex flex-col gap-1">
                {turn.dispatchedTasks.map((dispatched, index) => (
                  <li
                    className="flex items-center justify-between gap-2 rounded-xl bg-surface-secondary/70 px-2.5 py-1.5"
                    key={`${dispatched.taskId}-${index}`}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {dispatched.taskTitle ?? dispatched.taskId.slice(0, 8)}
                      </p>
                      <p className="text-[11px] text-muted">{dispatched.action}</p>
                    </div>
                    <Button size="sm" variant="ghost" onPress={() => onOpenTask(dispatched.taskId)}>
                      查看
                      <ArrowUpRightFromSquare aria-hidden className="size-3" />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {step.detail ? (
            <section className="flex flex-col gap-1.5">
              <h4 className="font-medium text-muted">步骤详情（脱敏）</h4>
              <pre className="max-h-80 overflow-auto rounded-xl bg-surface-secondary/70 p-2.5 font-mono text-[11px] leading-5 break-words whitespace-pre-wrap text-foreground">
                {JSON.stringify(step.detail, null, 2)}
              </pre>
            </section>
          ) : null}
        </div>
      </ScrollShadow>
    </div>
  );
}

export interface SchedulerTraceViewProps {
  onDateChange: (date: string) => void;
  onOpenTask: (taskId: string) => void;
  selectedDate: string | undefined;
}

export function SchedulerTraceView({
  onDateChange,
  onOpenTask,
  selectedDate,
}: SchedulerTraceViewProps) {
  const today = useMemo(() => formatLocalDateToday(), []);
  const datesQuery = useQuery(schedulerTraceDatesQueryOptions());
  const availableDates = useMemo(() => {
    const raw = datesQuery.data ?? [];
    if (raw.length === 0) return [today];
    return raw.includes(today) ? raw : [today, ...raw];
  }, [datesQuery.data, today]);

  const activeDate = selectedDate ?? availableDates[0] ?? today;
  const dayQuery = useQuery(schedulerTraceDayQueryOptions(activeDate));

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [isMobileDetailOpen, setIsMobileDetailOpen] = useState(false);

  const allItems = useMemo<readonly FlattenedTraceItem[]>(() => {
    const turns = dayQuery.data?.turns ?? [];
    const list: FlattenedTraceItem[] = [];
    turns.forEach((turn, turnIndex) => {
      const turnNumber = turnIndex + 1;
      for (const step of turn.steps) {
        const preview = summarizeStepDetail(step);
        list.push({
          id: `${turn.turnId}:${step.stepId}`,
          lane: STEP_KIND_META[step.kind].lane,
          preview,
          searchText: [
            step.label,
            STEP_KIND_META[step.kind].label,
            preview,
            turn.turnId,
            turn.modelId,
            turn.providerId,
          ]
            .join(" ")
            .toLowerCase(),
          step,
          turn,
          turnNumber,
        });
      }
    });
    return list;
  }, [dayQuery.data?.turns]);

  const visibleItems = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    if (!keyword) return allItems;
    return allItems.filter((item) => item.searchText.includes(keyword));
  }, [allItems, searchQuery]);

  const selectedItem = useMemo(
    () => visibleItems.find((item) => item.id === selectedItemId) ?? null,
    [selectedItemId, visibleItems],
  );

  useEffect(() => {
    if (selectedItemId && !visibleItems.some((item) => item.id === selectedItemId)) {
      setSelectedItemId(null);
      setIsMobileDetailOpen(false);
    }
  }, [selectedItemId, visibleItems]);

  const toolCallCount = useMemo(
    () =>
      allItems.filter(
        (item) =>
          item.step.kind === SchedulerTraceStepKind.TOOL_CALL ||
          item.step.kind === SchedulerTraceStepKind.ROUTE_DECISION,
      ).length,
    [allItems],
  );

  const timelineRange = useMemo(() => {
    if (visibleItems.length === 0) return null;
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = 0;
    for (const item of visibleItems) {
      if (item.step.startedAt < minStart) minStart = item.step.startedAt;
      if (item.step.endedAt > maxEnd) maxEnd = item.step.endedAt;
    }
    const spanMs = Math.max(1, maxEnd - minStart);
    return { maxEnd, minStart, spanMs };
  }, [visibleItems]);

  const turnMarkers = useMemo(() => {
    if (!timelineRange || !dayQuery.data) return [];
    return dayQuery.data.turns.map((turn, index) => ({
      leftPct: Math.max(
        0,
        Math.min(100, ((turn.startedAt - timelineRange.minStart) / timelineRange.spanMs) * 100),
      ),
      turnId: turn.turnId,
      turnNumber: index + 1,
    }));
  }, [dayQuery.data, timelineRange]);

  const summary = dayQuery.data?.summary;

  return (
    <section aria-label="调度 Trace" className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator/70 px-4 py-2">
        <div className="flex flex-wrap items-center gap-3">
          <Select
            aria-label="选择轨迹日期"
            className="w-36"
            value={activeDate}
            variant="secondary"
            onChange={(key) => {
              if (typeof key === "string") {
                setSelectedItemId(null);
                onDateChange(key);
              }
            }}
          >
            <Select.Trigger className="h-8 min-h-8 text-xs">
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {availableDates.map((date) => (
                  <ListBox.Item id={date} key={date} textValue={date}>
                    <span className="tabular-nums">{date}</span>
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>

          {summary ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
              <span>
                耗时{" "}
                <strong className="font-medium text-foreground">
                  {formatDurationCompact(summary.totalDurationMs)}
                </strong>
              </span>
              <span>
                轮次 <strong className="font-medium text-foreground">{summary.totalTurns}</strong>
              </span>
              <span>
                工具 <strong className="font-medium text-foreground">{toolCallCount}</strong>
              </span>
              <span>
                Tokens{" "}
                <strong className="font-medium text-foreground">
                  {formatTokenCountCompact(summary.totalTokens)}
                </strong>
              </span>
              {summary.failedTurns > 0 ? (
                <Chip
                  className="h-5 min-h-5 px-1.5 text-[11px]"
                  color="danger"
                  size="sm"
                  variant="soft"
                >
                  失败 {summary.failedTurns}
                </Chip>
              ) : summary.completedTurns > 0 ? (
                <Chip
                  className="h-5 min-h-5 px-1.5 text-[11px]"
                  color="success"
                  size="sm"
                  variant="soft"
                >
                  正常
                </Chip>
              ) : null}
              <span>
                显示 {visibleItems.length}/{allItems.length}
              </span>
            </div>
          ) : null}
        </div>

        <div className="relative w-full sm:w-56">
          <Input
            aria-label="搜索轨迹"
            className="h-8 text-xs"
            placeholder="搜索步骤、工具或模型…"
            value={searchQuery}
            variant="secondary"
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {searchQuery ? (
            <Button
              isIconOnly
              aria-label="清除搜索"
              className="absolute top-1/2 right-1 size-6 min-w-6 -translate-y-1/2"
              size="sm"
              variant="ghost"
              onPress={() => setSearchQuery("")}
            >
              <Xmark aria-hidden className="size-3.5" />
            </Button>
          ) : (
            <Magnifier
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted"
            />
          )}
        </div>
      </div>

      {dayQuery.isPending ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : dayQuery.isError ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState size="sm">
            <EmptyState.Media variant="icon">
              <CircleExclamation aria-hidden className="text-danger" />
            </EmptyState.Media>
            <EmptyState.Header>
              <EmptyState.Title>轨迹加载失败</EmptyState.Title>
              <EmptyState.Description>{dayQuery.error.message}</EmptyState.Description>
            </EmptyState.Header>
            <EmptyState.Content>
              <Button size="sm" variant="secondary" onPress={() => void dayQuery.refetch()}>
                重试
              </Button>
            </EmptyState.Content>
          </EmptyState>
        </div>
      ) : allItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState size="sm">
            <EmptyState.Media variant="icon">
              <ChartLine aria-hidden className="text-muted" />
            </EmptyState.Media>
            <EmptyState.Header>
              <EmptyState.Title>{activeDate} 暂无调度轨迹</EmptyState.Title>
              <EmptyState.Description>
                当调度助理处理对话或工具调用后，按日轨迹将自动记录在这里。
              </EmptyState.Description>
            </EmptyState.Header>
          </EmptyState>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {dayQuery.data.truncatedTrailingLine ? (
            <div className="shrink-0 px-4 pt-2">
              <Alert status="warning">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description className="text-xs">
                    检测到当日轨迹末行不完整，已自动忽略损坏末行。
                  </Alert.Description>
                </Alert.Content>
              </Alert>
            </div>
          ) : null}

          <div className="shrink-0 border-b border-separator/70 px-4 py-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted">
              <span>时间线（点击条目查看详情）</span>
              {timelineRange ? (
                <span className="tabular-nums">
                  {formatClockTime(timelineRange.minStart)} —{" "}
                  {formatClockTime(timelineRange.maxEnd)}
                </span>
              ) : null}
            </div>
            <div className="flex flex-col gap-1">
              {TRACE_LANE_ORDER.map((lane) => {
                const laneItems = visibleItems.filter((item) => item.lane === lane);
                return (
                  <div
                    className="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-2"
                    key={lane}
                  >
                    <span className="text-[11px] text-muted">{TRACE_LANE_LABELS[lane]}</span>
                    <div className="relative h-5 overflow-hidden rounded-md bg-surface-secondary/70">
                      {turnMarkers.map((marker) => (
                        <div
                          className="pointer-events-none absolute inset-y-0 border-l border-separator/70"
                          key={marker.turnId}
                          style={{ left: `${marker.leftPct}%` }}
                        />
                      ))}
                      {timelineRange
                        ? laneItems.map((item) => {
                            const leftPct =
                              ((item.step.startedAt - timelineRange.minStart) /
                                timelineRange.spanMs) *
                              100;
                            const widthPct = Math.max(
                              1.4,
                              (Math.max(item.step.durationMs, 1) / timelineRange.spanMs) * 100,
                            );
                            const isSelected = item.id === selectedItemId;
                            const colorClass =
                              item.step.status === SchedulerTraceStepStatus.ERROR
                                ? "bg-danger/75"
                                : STEP_KIND_META[item.step.kind].timelineClassName;
                            return (
                              <Button
                                aria-label={`Turn ${item.turnNumber} ${item.step.label}`}
                                className={`absolute top-1 h-3 min-h-0 min-w-[6px] rounded-xs p-0 ${colorClass} ${
                                  isSelected ? "opacity-100 brightness-110" : "opacity-80"
                                }`}
                                key={item.id}
                                style={{
                                  left: `${Math.min(98.5, Math.max(0, leftPct))}%`,
                                  width: `${Math.min(100 - leftPct, widthPct)}%`,
                                }}
                                variant="ghost"
                                onPress={() => {
                                  setSelectedItemId(item.id);
                                  setIsMobileDetailOpen(true);
                                }}
                              >
                                <span className="sr-only">{item.step.label}</span>
                              </Button>
                            );
                          })
                        : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
              <ul className="divide-y divide-separator/40">
                {visibleItems.map((item) => {
                  const isSelected = item.id === selectedItemId;
                  const meta = STEP_KIND_META[item.step.kind];
                  const isError =
                    item.step.status === SchedulerTraceStepStatus.ERROR ||
                    item.turn.status === SchedulerTraceStatus.FAILED;

                  return (
                    <li key={item.id}>
                      <Button
                        {...(isSelected ? { "aria-current": "true" as const } : {})}
                        className={`h-[30px] min-h-[30px] w-full justify-start gap-2.5 rounded-none px-4 text-left text-xs ${
                          isSelected ? "bg-accent-soft/45 text-foreground" : "bg-transparent"
                        }`}
                        variant="ghost"
                        onPress={() => {
                          setSelectedItemId(item.id);
                          setIsMobileDetailOpen(true);
                        }}
                      >
                        <span className="w-12 shrink-0 font-mono text-[11px] text-muted tabular-nums">
                          Turn {item.turnNumber}
                        </span>
                        <Chip
                          className={
                            isError
                              ? `${TRACE_CHIP_BASE} [--chip-bg:var(--danger-soft)] [--chip-fg:var(--danger-soft-foreground)]`
                              : meta.chipClassName
                          }
                          size="sm"
                          variant="soft"
                        >
                          {meta.label}
                        </Chip>
                        <span className="shrink-0 font-medium text-foreground">
                          {item.step.label}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-muted">
                          {item.preview || `${item.turn.providerId}/${item.turn.modelId}`}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums">
                          {formatDurationCompact(item.step.durationMs)}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </ScrollShadow>

            {selectedItem ? (
              <aside className="hidden h-full w-[clamp(320px,34%,420px)] shrink-0 border-l border-separator/70 lg:block">
                <StepDetailContent
                  item={selectedItem}
                  onClose={() => setSelectedItemId(null)}
                  onOpenTask={onOpenTask}
                />
              </aside>
            ) : null}
          </div>
        </div>
      )}

      <Drawer.Backdrop
        isOpen={Boolean(selectedItem) && isMobileDetailOpen}
        onOpenChange={(open) => {
          if (!open) setIsMobileDetailOpen(false);
        }}
      >
        <Drawer.Content className="lg:hidden" placement="bottom">
          <Drawer.Dialog className="h-[75svh] p-0">
            {selectedItem ? (
              <StepDetailContent
                item={selectedItem}
                onClose={() => setIsMobileDetailOpen(false)}
                onOpenTask={(taskId) => {
                  setIsMobileDetailOpen(false);
                  onOpenTask(taskId);
                }}
              />
            ) : null}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </section>
  );
}
