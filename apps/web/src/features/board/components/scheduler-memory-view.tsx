"use client";

import { EmptyState } from "@agile-avocation/ui-pro/empty-state";
import {
  ArrowRotateLeft,
  ArrowRotateRight,
  BookOpen,
  Calendar,
  CircleExclamation,
  FileText,
  Person,
  Plus,
  TrashBin,
} from "@gravity-ui/icons";
import {
  Alert,
  AlertDialog,
  Button,
  Form,
  Input,
  Label,
  Modal,
  ScrollShadow,
  SearchField,
  Skeleton,
  Spinner,
  TextArea,
  TextField,
  Tooltip,
  toast,
} from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { ApiRequestError } from "../../../api/request";
import {
  deleteSchedulerMemoryFile,
  type SchedulerJournalEntrySummary,
  type SchedulerMemoryDocument,
  writeSchedulerMemoryFile,
} from "../api/scheduler-api";
import {
  schedulerMemoryFileQueryOptions,
  schedulerMemoryOverviewQueryOptions,
  schedulerQueryKeys,
} from "../api/scheduler-queries";
import { SCHEDULER_MEMORY_CORE_SOURCE_IDS } from "../constants/board-task";
import { parseFrontmatterDocument, rebuildFrontmatterDocument } from "../utils/markdown-tiptap";
import { MemoryMarkdownEditor } from "./memory-markdown-editor";

const MemoryCategoryFilter = {
  ALL: "all",
  CORE: "core",
  JOURNAL: "journal",
  TOPICS: "topics",
} as const;
type MemoryCategoryFilter = (typeof MemoryCategoryFilter)[keyof typeof MemoryCategoryFilter];

const MEMORY_FILTER_ITEMS: readonly { id: MemoryCategoryFilter; label: string }[] = [
  { id: MemoryCategoryFilter.ALL, label: "全部" },
  { id: MemoryCategoryFilter.CORE, label: "核心文件" },
  { id: MemoryCategoryFilter.TOPICS, label: "主题记忆" },
  { id: MemoryCategoryFilter.JOURNAL, label: "按日流水" },
];

function resolveDocumentHeading(
  sourceId: string,
  overview:
    | {
        journal: { entries: readonly SchedulerJournalEntrySummary[] };
        memories: readonly { sourceId: string; title: string }[];
        soul: { name: string | null; sourceId: string };
      }
    | undefined,
): { category: string; title: string } {
  if (sourceId === SCHEDULER_MEMORY_CORE_SOURCE_IDS.SOUL) {
    return {
      category: "核心文件",
      title: overview?.soul.name ? `调度助理设定 · ${overview.soul.name}` : "调度助理设定",
    };
  }
  if (sourceId === SCHEDULER_MEMORY_CORE_SOURCE_IDS.USER_PROFILE) {
    return { category: "核心文件", title: "用户画像档案" };
  }
  if (sourceId === SCHEDULER_MEMORY_CORE_SOURCE_IDS.INDEX) {
    return { category: "核心文件", title: "记忆索引目录" };
  }
  const topic = overview?.memories.find((item) => item.sourceId === sourceId);
  if (topic) {
    return { category: "主题记忆", title: topic.title };
  }
  const journal = overview?.journal.entries.find((item) => item.sourceId === sourceId);
  if (journal) {
    return { category: "按日流水", title: journal.title };
  }
  const fallback = sourceId.split("/").pop()?.replace(/\.md$/i, "") ?? sourceId;
  return { category: "记忆文档", title: fallback };
}

function isMemoryConflictError(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.status === 409 || error.code === "SCHEDULER_MEMORY_CONFLICT")
  );
}

function normalizeTopicSourceId(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^memory\//i, "")
    .replace(/\.md$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  if (!cleaned || cleaned === "_index" || cleaned === "user-profile") return null;
  return `memory/${cleaned}.md`;
}

export interface SchedulerMemoryViewProps {
  onSelectSourceId: (sourceId: string | undefined) => void;
  selectedSourceId: string | undefined;
}

export function SchedulerMemoryView({
  onSelectSourceId,
  selectedSourceId,
}: SchedulerMemoryViewProps) {
  const queryClient = useQueryClient();
  const createFormId = useId();
  const [filter, setFilter] = useState<MemoryCategoryFilter>(MemoryCategoryFilter.ALL);
  const [search, setSearch] = useState("");
  const [extraJournals, setExtraJournals] = useState<SchedulerJournalEntrySummary[]>([]);
  const [journalCursor, setJournalCursor] = useState<string | undefined>(undefined);
  const [isLoadingMoreJournal, setIsLoadingMoreJournal] = useState(false);

  const [draftContent, setDraftContent] = useState("");
  const [loadedRevision, setLoadedRevision] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [editorResetCount, setEditorResetCount] = useState(0);
  const [saveConflictMessage, setSaveConflictMessage] = useState<string | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newTopicSlug, setNewTopicSlug] = useState("");
  const [newTopicContent, setNewTopicContent] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<{
    expectedRevision: string;
    sourceId: string;
    title: string;
  } | null>(null);
  const [deleteConflict, setDeleteConflict] = useState<string | null>(null);

  const overviewQuery = useQuery(schedulerMemoryOverviewQueryOptions());
  const overview = overviewQuery.data;

  const activeSourceId = selectedSourceId ?? SCHEDULER_MEMORY_CORE_SOURCE_IDS.SOUL;
  const fileQuery = useQuery({
    ...schedulerMemoryFileQueryOptions(activeSourceId),
    enabled: Boolean(activeSourceId),
  });
  const activeDoc: SchedulerMemoryDocument | undefined = fileQuery.data;

  useEffect(() => {
    if (!activeDoc) return;
    const revisionKey = `${activeDoc.sourceId}:${activeDoc.revision}`;
    if (loadedRevision !== revisionKey) {
      setDraftContent(activeDoc.content);
      setLoadedRevision(revisionKey);
      setIsDirty(false);
      setSaveConflictMessage(null);
      setEditorResetCount((count) => count + 1);
    }
  }, [activeDoc, loadedRevision]);

  const allJournalEntries = useMemo(() => {
    const base = overview?.journal.entries ?? [];
    if (extraJournals.length === 0) return base;
    const seen = new Set(base.map((entry) => entry.sourceId));
    return [...base, ...extraJournals.filter((entry) => !seen.has(entry.sourceId))];
  }, [extraJournals, overview?.journal.entries]);

  const nextJournalBefore = journalCursor ?? overview?.journal.nextBefore;

  const handleLoadMoreJournals = async () => {
    if (!nextJournalBefore || isLoadingMoreJournal) return;
    setIsLoadingMoreJournal(true);
    try {
      const nextPage = await queryClient.fetchQuery(
        schedulerMemoryOverviewQueryOptions(nextJournalBefore),
      );
      setExtraJournals((prev) => [...prev, ...nextPage.journal.entries]);
      setJournalCursor(nextPage.journal.nextBefore ?? "");
    } catch (error: unknown) {
      toast.danger(error instanceof Error ? error.message : "加载更早流水失败");
    } finally {
      setIsLoadingMoreJournal(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: writeSchedulerMemoryFile,
    onSuccess: (saved) => {
      queryClient.setQueryData(schedulerQueryKeys.memoryFile(saved.sourceId), saved);
      setDraftContent(saved.content);
      setLoadedRevision(`${saved.sourceId}:${saved.revision}`);
      setIsDirty(false);
      setSaveConflictMessage(null);
      void queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.memoryOverview() });
      toast.success("已保存");
    },
    onError: (error: unknown) => {
      if (isMemoryConflictError(error)) {
        setSaveConflictMessage(error instanceof Error ? error.message : "文件内容已在后台更新");
        return;
      }
      toast.danger(error instanceof Error ? error.message : "保存记忆文件失败");
    },
  });

  const createMutation = useMutation({
    mutationFn: writeSchedulerMemoryFile,
    onSuccess: (saved) => {
      queryClient.setQueryData(schedulerQueryKeys.memoryFile(saved.sourceId), saved);
      void queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.memoryOverview() });
      setIsCreateOpen(false);
      setNewTopicSlug("");
      setNewTopicContent("");
      onSelectSourceId(saved.sourceId);
      toast.success("已创建主题记忆");
    },
    onError: (error: unknown) => {
      toast.danger(error instanceof Error ? error.message : "创建主题记忆失败");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({ expectedRevision, sourceId }: { expectedRevision: string; sourceId: string }) =>
      deleteSchedulerMemoryFile(sourceId, expectedRevision),
    onSuccess: (_, variables) => {
      queryClient.removeQueries({ queryKey: schedulerQueryKeys.memoryFile(variables.sourceId) });
      void queryClient.invalidateQueries({ queryKey: schedulerQueryKeys.memoryOverview() });
      setDeleteTarget(null);
      setDeleteConflict(null);
      if (activeSourceId === variables.sourceId) {
        onSelectSourceId(SCHEDULER_MEMORY_CORE_SOURCE_IDS.SOUL);
      }
      toast.success("已移除记忆文件");
    },
    onError: (error: unknown) => {
      if (isMemoryConflictError(error)) {
        setDeleteConflict(error instanceof Error ? error.message : "文件内容已在后台更新");
        return;
      }
      toast.danger(error instanceof Error ? error.message : "移除记忆文件失败");
    },
  });

  const keyword = search.trim().toLowerCase();

  const coreEntries = useMemo(() => {
    if (!overview) return [];
    const items = [
      {
        icon: <Person aria-hidden className="size-4 text-muted" />,
        name: overview.soul.name ? `SOUL.md · ${overview.soul.name}` : "SOUL.md",
        sourceId: overview.soul.sourceId,
        summary: overview.soul.summary || "调度助理身份与行事风格设定",
      },
      {
        icon: <FileText aria-hidden className="size-4 text-muted" />,
        name: "memory/user-profile.md",
        sourceId: overview.userProfile?.sourceId ?? SCHEDULER_MEMORY_CORE_SOURCE_IDS.USER_PROFILE,
        summary: overview.userProfile?.summary || "用户偏好与协作习惯档案",
      },
      {
        icon: <BookOpen aria-hidden className="size-4 text-muted" />,
        name: "memory/_index.md",
        sourceId: overview.index?.sourceId ?? SCHEDULER_MEMORY_CORE_SOURCE_IDS.INDEX,
        summary: "主题记忆索引（写入/删除主题后自动维护）",
      },
    ];
    if (!keyword) return items;
    return items.filter((item) =>
      `${item.name} ${item.sourceId} ${item.summary}`.toLowerCase().includes(keyword),
    );
  }, [keyword, overview]);

  const topicEntries = useMemo(() => {
    const items = overview?.memories ?? [];
    if (!keyword) return items;
    return items.filter((item) =>
      `${item.title} ${item.sourceId} ${item.summary}`.toLowerCase().includes(keyword),
    );
  }, [keyword, overview?.memories]);

  const journalEntries = useMemo(() => {
    if (!keyword) return allJournalEntries;
    return allJournalEntries.filter((item) =>
      `${item.date} ${item.title} ${item.sourceId} ${item.preview}`.toLowerCase().includes(keyword),
    );
  }, [allJournalEntries, keyword]);

  const normalizedSlugPreview = normalizeTopicSourceId(newTopicSlug);
  const parsedDoc = useMemo(() => parseFrontmatterDocument(draftContent), [draftContent]);
  const initialParsedDoc = useMemo(
    () => parseFrontmatterDocument(activeDoc?.content ?? ""),
    [activeDoc?.content],
  );
  const docHeading = useMemo(
    () => resolveDocumentHeading(activeSourceId, overview),
    [activeSourceId, overview],
  );

  const triggerSave = () => {
    if (!activeDoc || !isDirty || saveConflictMessage !== null || saveMutation.isPending) return;
    saveMutation.mutate({
      content: draftContent,
      expectedRevision: activeDoc.revision,
      sourceId: activeDoc.sourceId,
    });
  };

  const handleRefreshConflict = async () => {
    const refreshed = await fileQuery.refetch();
    if (refreshed.data) {
      setDraftContent(refreshed.data.content);
      setLoadedRevision(`${refreshed.data.sourceId}:${refreshed.data.revision}`);
      setIsDirty(false);
      setSaveConflictMessage(null);
      setEditorResetCount((count) => count + 1);
      toast.success("已刷新为最新内容");
    }
  };

  return (
    <section aria-label="调度记忆" className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <aside className="flex h-full min-h-0 w-full flex-col border-b border-separator/70 bg-background md:w-[330px] md:shrink-0 md:border-r md:border-b-0 lg:w-[360px]">
          <div className="flex shrink-0 flex-col gap-3 border-b border-separator/70 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-foreground">调度记忆</h2>
                <p className="mt-0.5 text-xs text-muted">
                  维护调度助理的核心设定、主题记忆与按日流水。
                </p>
              </div>
              <Button
                className="shrink-0"
                size="sm"
                variant="secondary"
                onPress={() => setIsCreateOpen(true)}
              >
                <Plus aria-hidden className="size-4" />
                新建主题
              </Button>
            </div>

            <SearchField
              aria-label="搜索调度记忆"
              value={search}
              variant="secondary"
              onChange={setSearch}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder="搜索记忆文件或摘要" />
                <SearchField.ClearButton aria-label="清除搜索" />
              </SearchField.Group>
            </SearchField>

            <ToggleButtonGroup
              aria-label="筛选记忆分类"
              className="flex flex-wrap gap-1"
              disallowEmptySelection
              selectedKeys={[filter]}
              selectionMode="single"
              onSelectionChange={(keys) => {
                const [first] = keys;
                const matched = MEMORY_FILTER_ITEMS.find((item) => item.id === first);
                if (matched) setFilter(matched.id);
              }}
            >
              {MEMORY_FILTER_ITEMS.map((item) => (
                <ToggleButton
                  className="h-7 cursor-[var(--cursor-interactive)] rounded-lg px-2.5 text-xs text-muted outline-none hover:bg-default data-[focus-visible]:bg-default data-[selected]:bg-accent-soft data-[selected]:font-medium data-[selected]:text-accent-soft-foreground"
                  id={item.id}
                  key={item.id}
                >
                  {item.label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </div>

          <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
            {overviewQuery.isPending ? (
              <div aria-busy="true" className="flex flex-col gap-2 p-3" role="status">
                {["one", "two", "three", "four"].map((item) => (
                  <div className="flex min-h-14 items-center gap-3 px-2 py-1.5" key={item}>
                    <Skeleton aria-hidden className="size-9 shrink-0 rounded-xl" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton aria-hidden className="h-4 w-40 rounded-lg" />
                      <Skeleton aria-hidden className="h-3 w-full rounded-lg" />
                    </div>
                  </div>
                ))}
              </div>
            ) : overviewQuery.isError ? (
              <div className="p-4">
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>记忆概览加载失败</Alert.Title>
                    <Alert.Description>{overviewQuery.error.message}</Alert.Description>
                    <Button
                      className="mt-2"
                      size="sm"
                      variant="tertiary"
                      onPress={() => void overviewQuery.refetch()}
                    >
                      重试
                    </Button>
                  </Alert.Content>
                </Alert>
              </div>
            ) : (
              <div className="flex flex-col gap-5 p-3">
                {(filter === MemoryCategoryFilter.ALL || filter === MemoryCategoryFilter.CORE) &&
                coreEntries.length > 0 ? (
                  <section>
                    <h3 className="mb-1.5 px-2 text-xs font-medium text-muted">核心文件</h3>
                    <ul className="flex flex-col gap-1">
                      {coreEntries.map((item) => {
                        const isSelected = activeSourceId === item.sourceId;
                        return (
                          <li className="relative rounded-xl" key={item.sourceId}>
                            <Button
                              {...(isSelected ? { "aria-current": "page" as const } : {})}
                              className={`h-auto w-full items-center justify-start gap-3 rounded-xl px-2.5 py-2 text-left whitespace-normal ${
                                isSelected ? "bg-accent-soft/50" : "bg-transparent"
                              }`}
                              variant="ghost"
                              onPress={() => onSelectSourceId(item.sourceId)}
                            >
                              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-default">
                                {item.icon}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium text-foreground">
                                  {item.name}
                                </span>
                                <span className="mt-0.5 line-clamp-1 block text-xs text-muted">
                                  {item.summary}
                                </span>
                              </span>
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {filter === MemoryCategoryFilter.ALL || filter === MemoryCategoryFilter.TOPICS ? (
                  <section>
                    <div className="mb-1.5 flex items-center justify-between px-2">
                      <h3 className="text-xs font-medium text-muted">
                        主题记忆（{topicEntries.length}）
                      </h3>
                      {overview?.memoriesTruncated ? (
                        <span className="text-[11px] text-muted">已按上限截断</span>
                      ) : null}
                    </div>
                    {topicEntries.length === 0 ? (
                      <p className="px-2 py-2 text-xs text-muted">暂无主题记忆</p>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {topicEntries.map((item) => {
                          const isSelected = activeSourceId === item.sourceId;
                          return (
                            <li className="relative rounded-xl" key={item.sourceId}>
                              <Button
                                {...(isSelected ? { "aria-current": "page" as const } : {})}
                                className={`h-auto w-full items-center justify-start gap-3 rounded-xl px-2.5 py-2 text-left whitespace-normal ${
                                  isSelected ? "bg-accent-soft/50" : "bg-transparent"
                                }`}
                                variant="ghost"
                                onPress={() => onSelectSourceId(item.sourceId)}
                              >
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-default">
                                  <FileText aria-hidden className="size-4 text-muted" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-medium text-foreground">
                                    {item.title}
                                  </span>
                                  <span className="mt-0.5 line-clamp-1 block text-xs text-muted">
                                    {item.summary || item.sourceId}
                                  </span>
                                </span>
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                ) : null}

                {filter === MemoryCategoryFilter.ALL || filter === MemoryCategoryFilter.JOURNAL ? (
                  <section>
                    <h3 className="mb-1.5 px-2 text-xs font-medium text-muted">
                      按日流水（{journalEntries.length}）
                    </h3>
                    {journalEntries.length === 0 ? (
                      <p className="px-2 py-2 text-xs text-muted">暂无按日流水</p>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {journalEntries.map((entry) => {
                          const isSelected = activeSourceId === entry.sourceId;
                          return (
                            <li className="relative rounded-xl" key={entry.sourceId}>
                              <Button
                                {...(isSelected ? { "aria-current": "page" as const } : {})}
                                className={`h-auto w-full items-center justify-start gap-3 rounded-xl px-2.5 py-2 text-left whitespace-normal ${
                                  isSelected ? "bg-accent-soft/50" : "bg-transparent"
                                }`}
                                variant="ghost"
                                onPress={() => onSelectSourceId(entry.sourceId)}
                              >
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-default">
                                  <Calendar aria-hidden className="size-4 text-muted" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-1.5">
                                    <span className="truncate text-sm font-medium text-foreground">
                                      {entry.title}
                                    </span>
                                    <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums">
                                      {entry.date}
                                    </span>
                                  </span>
                                  <span className="mt-0.5 line-clamp-1 block text-xs text-muted">
                                    {entry.preview || entry.sourceId}
                                  </span>
                                </span>
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {nextJournalBefore ? (
                      <div className="mt-2 px-2">
                        <Button
                          fullWidth
                          isPending={isLoadingMoreJournal}
                          size="sm"
                          variant="tertiary"
                          onPress={() => void handleLoadMoreJournals()}
                        >
                          加载更早流水
                        </Button>
                      </div>
                    ) : null}
                  </section>
                ) : null}
              </div>
            )}
          </ScrollShadow>
        </aside>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-secondary/35">
          {fileQuery.isPending ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner />
            </div>
          ) : fileQuery.isError ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState size="sm">
                <EmptyState.Media variant="icon">
                  <CircleExclamation aria-hidden className="text-danger" />
                </EmptyState.Media>
                <EmptyState.Header>
                  <EmptyState.Title>无法读取 {activeSourceId}</EmptyState.Title>
                  <EmptyState.Description>{fileQuery.error.message}</EmptyState.Description>
                </EmptyState.Header>
                <EmptyState.Content>
                  <Button size="sm" variant="secondary" onPress={() => void fileQuery.refetch()}>
                    重试
                  </Button>
                </EmptyState.Content>
              </EmptyState>
            </div>
          ) : activeDoc ? (
            <>
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator/60 bg-background/80 px-5 py-2.5 backdrop-blur-sm">
                <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
                  <span className="shrink-0">{docHeading.category}</span>
                  <span aria-hidden className="opacity-50">
                    /
                  </span>
                  <span className="truncate font-mono text-foreground">{activeDoc.sourceId}</span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isDirty ? (
                    <Button
                      isDisabled={saveMutation.isPending}
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        setDraftContent(activeDoc.content);
                        setIsDirty(false);
                        setSaveConflictMessage(null);
                        setEditorResetCount((count) => count + 1);
                      }}
                    >
                      <ArrowRotateLeft aria-hidden className="size-3.5" />
                      还原
                    </Button>
                  ) : null}

                  <Button
                    isDisabled={!isDirty || saveConflictMessage !== null}
                    isPending={saveMutation.isPending}
                    size="sm"
                    variant="primary"
                    onPress={triggerSave}
                  >
                    保存
                  </Button>

                  {!activeDoc.isProtected ? (
                    <Tooltip delay={0}>
                      <Button
                        isIconOnly
                        aria-label={`移除 ${activeDoc.sourceId}`}
                        className="text-muted data-[hovered]:text-danger"
                        size="sm"
                        variant="ghost"
                        onPress={() => {
                          setDeleteConflict(null);
                          setDeleteTarget({
                            expectedRevision: activeDoc.revision,
                            sourceId: activeDoc.sourceId,
                            title: activeDoc.sourceId,
                          });
                        }}
                      >
                        <TrashBin aria-hidden className="size-4" />
                      </Button>
                      <Tooltip.Content>移除此记忆文件</Tooltip.Content>
                    </Tooltip>
                  ) : null}
                </div>
              </header>

              {saveConflictMessage ? (
                <div className="mx-auto w-full max-w-[820px] shrink-0 px-5 pt-4">
                  <Alert status="warning">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Title>内容已在后台更新，请刷新</Alert.Title>
                      <Alert.Description>
                        {saveConflictMessage}。请先复制保留当前编辑内容，再手动刷新最新版本。
                      </Alert.Description>
                      <div className="mt-2">
                        <Button
                          isPending={fileQuery.isFetching}
                          size="sm"
                          variant="secondary"
                          onPress={() => void handleRefreshConflict()}
                        >
                          <ArrowRotateRight aria-hidden className="size-4" />
                          刷新最新内容
                        </Button>
                      </div>
                    </Alert.Content>
                  </Alert>
                </div>
              ) : null}

              <ScrollShadow className="min-h-0 flex-1 overscroll-y-contain" orientation="vertical">
                <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col px-4 py-6 sm:px-8 sm:py-8">
                  <div className="flex flex-1 flex-col rounded-2xl border border-separator/70 bg-surface px-6 py-6 sm:px-10 sm:py-8">
                    <div className="mb-4 flex flex-col gap-1.5">
                      <h1 className="text-xl font-semibold tracking-tight text-foreground">
                        {docHeading.title}
                      </h1>

                      {parsedDoc.hasFrontmatter ? (
                        <Input
                          aria-label="文档简介"
                          className="h-auto border-0! bg-transparent! px-0! py-0.5! text-sm text-muted shadow-none! placeholder:text-muted/60"
                          placeholder="添加一句简介，帮助调度助理理解这份记忆的用途…"
                          value={parsedDoc.description ?? ""}
                          onChange={(event) => {
                            setDraftContent(
                              rebuildFrontmatterDocument(
                                parsedDoc,
                                event.target.value,
                                parsedDoc.body,
                              ),
                            );
                            setIsDirty(true);
                          }}
                          onKeyDown={(event) => {
                            if (
                              (event.metaKey || event.ctrlKey) &&
                              event.key.toLowerCase() === "s"
                            ) {
                              event.preventDefault();
                              triggerSave();
                            }
                          }}
                        />
                      ) : null}
                    </div>

                    <MemoryMarkdownEditor
                      initialMarkdown={initialParsedDoc.body}
                      key={`${activeDoc.sourceId}:${activeDoc.revision}:${editorResetCount}`}
                      onChangeMarkdown={(nextBody) => {
                        setDraftContent((current) => {
                          const latestParsed = parseFrontmatterDocument(current);
                          return rebuildFrontmatterDocument(
                            latestParsed,
                            latestParsed.description,
                            nextBody,
                          );
                        });
                        setIsDirty(true);
                      }}
                      onSaveShortcut={triggerSave}
                    />
                  </div>
                </div>
              </ScrollShadow>
            </>
          ) : null}
        </div>
      </div>

      <Modal.Backdrop
        isOpen={isCreateOpen}
        onOpenChange={(open) => {
          if (!open && !createMutation.isPending) setIsCreateOpen(false);
        }}
      >
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-[540px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>新建主题记忆</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <Form
                className="flex flex-col gap-4"
                id={createFormId}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!normalizedSlugPreview || !newTopicContent.trim()) return;
                  createMutation.mutate({
                    content: newTopicContent,
                    expectedRevision: null,
                    sourceId: normalizedSlugPreview,
                  });
                }}
              >
                <TextField
                  isRequired
                  value={newTopicSlug}
                  variant="secondary"
                  onChange={setNewTopicSlug}
                >
                  <Label>主题文件名（英文 slug）</Label>
                  <Input autoFocus placeholder="例如：release-checklist" />
                  <span className="text-xs text-muted">
                    保存路径：{normalizedSlugPreview ?? "memory/<slug>.md"}
                  </span>
                </TextField>

                <TextField
                  isRequired
                  value={newTopicContent}
                  variant="secondary"
                  onChange={setNewTopicContent}
                >
                  <Label>Markdown 内容</Label>
                  <TextArea
                    className="font-mono text-xs"
                    placeholder={"# 发布检查清单\n\n- 确认 pnpm typecheck 与 build 通过"}
                    rows={8}
                    variant="secondary"
                  />
                </TextField>
              </Form>
            </Modal.Body>
            <Modal.Footer>
              <Button
                isDisabled={createMutation.isPending}
                variant="tertiary"
                onPress={() => setIsCreateOpen(false)}
              >
                取消
              </Button>
              <Button
                form={createFormId}
                isDisabled={!normalizedSlugPreview || !newTopicContent.trim()}
                isPending={createMutation.isPending}
                type="submit"
              >
                创建
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <AlertDialog.Backdrop
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) {
            setDeleteTarget(null);
            setDeleteConflict(null);
          }
        }}
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[440px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="warning" />
              <AlertDialog.Heading>移除这条记忆文件？</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p className="font-mono text-sm break-words">{deleteTarget?.title}</p>
              <p className="mt-2 text-sm text-muted">移除后将同步更新索引，此操作不可撤销。</p>
              {deleteConflict ? (
                <Alert className="mt-3" status="warning">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>文件已在后台更新</Alert.Title>
                    <Alert.Description>{deleteConflict}</Alert.Description>
                    <div className="mt-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={async () => {
                          if (!deleteTarget) return;
                          const latest = await queryClient.fetchQuery(
                            schedulerMemoryFileQueryOptions(deleteTarget.sourceId),
                          );
                          setDeleteTarget({
                            ...deleteTarget,
                            expectedRevision: latest.revision,
                          });
                          setDeleteConflict(null);
                          toast.success("已刷新最新版本号");
                        }}
                      >
                        <ArrowRotateRight aria-hidden className="size-4" />
                        刷新最新内容
                      </Button>
                    </div>
                  </Alert.Content>
                </Alert>
              ) : null}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button
                isDisabled={deleteMutation.isPending}
                variant="tertiary"
                onPress={() => {
                  setDeleteTarget(null);
                  setDeleteConflict(null);
                }}
              >
                取消
              </Button>
              <Button
                isDisabled={deleteConflict !== null}
                isPending={deleteMutation.isPending}
                variant="danger"
                onPress={() => {
                  if (!deleteTarget) return;
                  deleteMutation.mutate({
                    expectedRevision: deleteTarget.expectedRevision,
                    sourceId: deleteTarget.sourceId,
                  });
                }}
              >
                确认移除
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </section>
  );
}
