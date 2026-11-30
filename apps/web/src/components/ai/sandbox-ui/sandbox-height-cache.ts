const MAX_CACHED_SANDBOX_HEIGHTS = 200;

/**
 * 记录沙箱最终测得的内容高度。
 * 虚拟列表滚出视口会卸载 iframe，重新挂载时用缓存高度占位并用于列表预估，避免回看历史时高度跳动。
 */
const sandboxHeightCache = new Map<string, number>();

/** 读取历史卡片上次测得的高度。 */
export function getCachedSandboxHeight(cacheKey: string): number | undefined {
  return sandboxHeightCache.get(cacheKey);
}

/** 保存最终高度并淘汰最早更新的条目。 */
export function setCachedSandboxHeight(cacheKey: string, height: number): void {
  sandboxHeightCache.delete(cacheKey);
  sandboxHeightCache.set(cacheKey, height);
  if (sandboxHeightCache.size > MAX_CACHED_SANDBOX_HEIGHTS) {
    const oldestKey = sandboxHeightCache.keys().next().value;
    if (oldestKey !== undefined) sandboxHeightCache.delete(oldestKey);
  }
}
