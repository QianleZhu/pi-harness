import type {
  GenerativeUiStateMap,
  GenerativeUiStateValue,
} from "@pi-harness/agent-runtime/generative-ui";

const MAX_CACHED_GENERATIVE_UI_STATES = 200;

export interface CachedGenerativeUiEntry {
  dirtyKeys: Set<string>;
  state: GenerativeUiStateMap;
  tabs: Record<string, string>;
}

/**
 * 缓存预置组件卡片的交互状态与选项卡选中态。
 * 虚拟列表滚出视口会卸载卡片，滑回时从该 LRU 缓存恢复用户填写内容，避免表单和 Tab 状态重置。
 */
const generativeUiStateCache = new Map<string, CachedGenerativeUiEntry>();

function touchEntry(cacheKey: string): CachedGenerativeUiEntry {
  const existing = generativeUiStateCache.get(cacheKey);
  if (existing) {
    generativeUiStateCache.delete(cacheKey);
    generativeUiStateCache.set(cacheKey, existing);
    return existing;
  }
  const created: CachedGenerativeUiEntry = {
    dirtyKeys: new Set<string>(),
    state: {},
    tabs: {},
  };
  generativeUiStateCache.set(cacheKey, created);
  if (generativeUiStateCache.size > MAX_CACHED_GENERATIVE_UI_STATES) {
    const oldestKey = generativeUiStateCache.keys().next().value;
    if (oldestKey !== undefined) generativeUiStateCache.delete(oldestKey);
  }
  return created;
}

export function getCachedGenerativeUiEntry(cacheKey: string): CachedGenerativeUiEntry | undefined {
  return generativeUiStateCache.get(cacheKey);
}

export function setCachedGenerativeUiField(
  cacheKey: string,
  fieldKey: string,
  value: GenerativeUiStateValue,
): void {
  const entry = touchEntry(cacheKey);
  entry.dirtyKeys.add(fieldKey);
  entry.state[fieldKey] = value;
}

export function getCachedGenerativeUiTab(cacheKey: string, tabKey: string): string | undefined {
  return generativeUiStateCache.get(cacheKey)?.tabs[tabKey];
}

export function setCachedGenerativeUiTab(
  cacheKey: string,
  tabKey: string,
  selectedTabId: string,
): void {
  const entry = touchEntry(cacheKey);
  entry.tabs[tabKey] = selectedTabId;
}

export function clearGenerativeUiStateCache(): void {
  generativeUiStateCache.clear();
}
