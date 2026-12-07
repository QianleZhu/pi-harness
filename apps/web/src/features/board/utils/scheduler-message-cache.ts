import { type InfiniteData, replaceEqualDeep } from "@tanstack/react-query";
import type { SchedulerMessage, SchedulerMessagePage } from "../api/scheduler-api";
import { SchedulerCardStatus } from "../constants/board-task";

export type SchedulerMessageHistory = InfiniteData<SchedulerMessagePage, number | undefined>;

/** 卡片进入终态后，先前的活跃版本不能覆盖它。 */
export function selectLatestSchedulerMessage(
  current: SchedulerMessage,
  incoming: SchedulerMessage,
): SchedulerMessage {
  if (current.updatedAt > incoming.updatedAt) return current;
  if (
    current.updatedAt === incoming.updatedAt &&
    incoming.cardStatus === SchedulerCardStatus.ACTIVE &&
    current.cardStatus !== incoming.cardStatus
  ) {
    return current;
  }
  return incoming;
}

/** 合并在 HTTP 请求期间收到的 SSE，保留快照本身的历史分页边界。 */
export function mergeSchedulerMessageHistory(
  cachedData: unknown,
  incomingData: unknown,
): SchedulerMessageHistory {
  const cached = cachedData as SchedulerMessageHistory | undefined;
  const incoming = incomingData as SchedulerMessageHistory;
  const latest = incoming.pages[0];
  if (!cached || !latest) return incoming;

  const cachedById = new Map(
    cached.pages.flatMap(({ messages }) => messages.map((item) => [item.id, item] as const)),
  );
  const latestSnapshotSeq = latest.messages.at(-1)?.seq ?? 0;
  const liveTail = cached.pages[0]?.messages.filter((item) => item.seq > latestSnapshotSeq) ?? [];
  const pages = incoming.pages.map((page, index) => {
    const messages = page.messages.map((item) => {
      const current = cachedById.get(item.id);
      return current ? selectLatestSchedulerMessage(current, item) : item;
    });
    // 只把快照之后的新消息加回最新页，保留原有 beforeSeq 分页位置。
    if (index === 0) messages.push(...liveTail);
    return { ...page, messages, oldestSeq: messages[0]?.seq ?? null };
  });
  return replaceEqualDeep(cached, { ...incoming, pages });
}
