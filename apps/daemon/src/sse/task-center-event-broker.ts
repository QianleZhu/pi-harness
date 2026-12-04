import { randomUUID } from "node:crypto";
import type { TaskCenterEventType } from "../schemas/board-task.js";

export const MAX_TASK_CENTER_REPLAY_EVENTS = 1_024;

export interface TaskCenterEvent {
  data: unknown;
  id: string;
  seq: number;
  timestamp: number;
  type: TaskCenterEventType;
}

export type TaskCenterSnapshotReason = "gap" | "restarted" | "unknown_event_id";

export interface TaskCenterReplayResult {
  currentSeq: number;
  events: readonly TaskCenterEvent[];
  reason?: TaskCenterSnapshotReason;
  snapshotRequired: boolean;
}

export type TaskCenterEventSubscriber = (event: TaskCenterEvent) => void;

/** 全局轻量任务中心事件广播器：单调递增 seq + 1,024 条环形缓冲，不推送 token delta。 */
export class TaskCenterEventBroker {
  private readonly buffer: TaskCenterEvent[] = [];
  private readonly subscribers = new Set<TaskCenterEventSubscriber>();
  private latestSeq = 0;

  public constructor(private readonly maxRetainedEvents = MAX_TASK_CENTER_REPLAY_EVENTS) {}

  public get currentSeq(): number {
    return this.latestSeq;
  }

  public publish(
    type: TaskCenterEventType,
    data: unknown,
    timestamp = Date.now(),
  ): TaskCenterEvent {
    this.latestSeq += 1;
    const event: TaskCenterEvent = {
      data,
      id: randomUUID(),
      seq: this.latestSeq,
      timestamp,
      type,
    };
    if (this.maxRetainedEvents > 0) {
      this.buffer.push(event);
      if (this.buffer.length > this.maxRetainedEvents) {
        this.buffer.splice(0, this.buffer.length - this.maxRetainedEvents);
      }
    }
    for (const subscriber of [...this.subscribers]) {
      subscriber(event);
    }
    return event;
  }

  public findSeqByEventId(eventId: string): number | null {
    const matched = this.buffer.find((event) => event.id === eventId);
    return matched?.seq ?? null;
  }

  public replay(afterSeq: number): TaskCenterReplayResult {
    const currentSeq = this.latestSeq;
    if (afterSeq > currentSeq) {
      return {
        currentSeq,
        events: [],
        reason: "restarted",
        snapshotRequired: true,
      };
    }
    if (afterSeq === currentSeq) {
      return {
        currentSeq,
        events: [],
        snapshotRequired: false,
      };
    }
    const oldestSeq = this.buffer[0]?.seq;
    if (oldestSeq === undefined || afterSeq < oldestSeq - 1) {
      return {
        currentSeq,
        events: [],
        reason: "gap",
        snapshotRequired: true,
      };
    }
    return {
      currentSeq,
      events: this.buffer.filter((event) => event.seq > afterSeq),
      snapshotRequired: false,
    };
  }

  public subscribe(subscriber: TaskCenterEventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  public clear(): void {
    this.subscribers.clear();
    this.buffer.length = 0;
  }
}
