import {
  type RunInputAttachment,
  type RunInputContextReference,
  RunMode,
  type RunUserInput,
  UserContextReferenceKind,
} from "@pi-harness/agent-runtime";
import { isPlainObject } from "es-toolkit";
import type { DispatchQueueRecord } from "../storage/dispatch-queue-repository.js";
import type { DispatchQueueItemVo } from "../vo/dispatch-queue-vo.js";

const VALID_REFERENCE_KINDS = new Set<string>(Object.values(UserContextReferenceKind));

interface SanitizedAttachment {
  mimeType: string;
  name: string;
  size: number;
}

interface ParsedPayloadSummary {
  attachmentCount: number;
  attachments: readonly SanitizedAttachment[];
  mode?: RunMode;
  prompt: string;
  referenceCount: number;
  references: readonly RunInputContextReference[];
}

function readMode(value: unknown): RunMode | undefined {
  if (value === RunMode.DEFAULT || value === RunMode.PLAN) return value;
  return undefined;
}

function readReferences(value: unknown): RunInputContextReference[] {
  if (!Array.isArray(value)) return [];
  const references: RunInputContextReference[] = [];
  for (const item of value) {
    if (
      !isPlainObject(item) ||
      typeof item.kind !== "string" ||
      !VALID_REFERENCE_KINDS.has(item.kind) ||
      typeof item.path !== "string" ||
      item.path.length === 0
    ) {
      continue;
    }
    references.push({
      kind: item.kind as UserContextReferenceKind,
      path: item.path,
    });
  }
  return references;
}

function readSanitizedAttachments(value: unknown): SanitizedAttachment[] {
  if (!Array.isArray(value)) return [];
  const attachments: SanitizedAttachment[] = [];
  for (const item of value) {
    if (
      !isPlainObject(item) ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.size !== "number"
    ) {
      continue;
    }
    attachments.push({
      mimeType: item.mimeType,
      name: item.name,
      size: item.size,
    });
  }
  return attachments;
}

function readFullAttachments(value: unknown): RunInputAttachment[] {
  if (!Array.isArray(value)) return [];
  const attachments: RunInputAttachment[] = [];
  for (const item of value) {
    if (
      !isPlainObject(item) ||
      typeof item.data !== "string" ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.size !== "number"
    ) {
      continue;
    }
    attachments.push({
      data: item.data,
      mimeType: item.mimeType,
      name: item.name,
      size: item.size,
    });
  }
  return attachments;
}

export function serializeDispatchPayload(
  input: RunUserInput,
  options: { omitAttachmentData?: boolean } = {},
): string {
  const payload = {
    attachments: options.omitAttachmentData
      ? input.attachments.map(({ mimeType, name, size }) => ({ mimeType, name, size }))
      : input.attachments.map(({ data, mimeType, name, size }) => ({ data, mimeType, name, size })),
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    prompt: input.prompt,
    references: input.references.map(({ kind, path }) => ({ kind, path })),
  };
  return JSON.stringify(payload);
}

export function parseDispatchPayload(payloadJson: string): RunUserInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson) as unknown;
  } catch {
    throw new Error("排队消息 payload JSON 已损坏");
  }
  if (!isPlainObject(parsed) || typeof parsed.prompt !== "string") {
    throw new Error("排队消息 payload 格式无效");
  }
  const mode = readMode(parsed.mode);
  return {
    attachments: readFullAttachments(parsed.attachments),
    ...(mode === undefined ? {} : { mode }),
    prompt: parsed.prompt,
    references: readReferences(parsed.references),
  };
}

export function updateDispatchPayloadPrompt(payloadJson: string, prompt: string): string {
  const input = parseDispatchPayload(payloadJson);
  return serializeDispatchPayload({ ...input, prompt });
}

export function stripDispatchPayloadAttachmentData(payloadJson: string): string {
  const summary = summarizeDispatchPayload(payloadJson);
  return JSON.stringify({
    attachments: summary.attachments,
    ...(summary.mode === undefined ? {} : { mode: summary.mode }),
    prompt: summary.prompt,
    references: summary.references,
  });
}

export function summarizeDispatchPayload(payloadJson: string): ParsedPayloadSummary {
  try {
    const parsed = JSON.parse(payloadJson) as unknown;
    if (!isPlainObject(parsed)) {
      return {
        attachmentCount: 0,
        attachments: [],
        prompt: "",
        referenceCount: 0,
        references: [],
      };
    }
    const attachments = readSanitizedAttachments(parsed.attachments);
    const references = readReferences(parsed.references);
    const mode = readMode(parsed.mode);
    return {
      attachmentCount: attachments.length,
      attachments,
      ...(mode === undefined ? {} : { mode }),
      prompt: typeof parsed.prompt === "string" ? parsed.prompt : "",
      referenceCount: references.length,
      references,
    };
  } catch {
    return {
      attachmentCount: 0,
      attachments: [],
      prompt: "",
      referenceCount: 0,
      references: [],
    };
  }
}

export function toDispatchQueueItemVo(record: DispatchQueueRecord): DispatchQueueItemVo {
  const summary = summarizeDispatchPayload(record.payloadJson);
  const sanitizedPayloadJson = JSON.stringify({
    attachments: summary.attachments,
    ...(summary.mode === undefined ? {} : { mode: summary.mode }),
    prompt: summary.prompt,
    references: summary.references,
  });
  return {
    attachmentCount: summary.attachmentCount,
    createdAt: record.createdAt,
    deliveryMode: record.deliveryMode,
    dispatchedRunId: record.dispatchedRunId,
    handbackCount: record.handbackCount,
    id: record.id,
    originImMessageId: record.originImMessageId,
    pauseReason: record.pauseReason,
    payloadJson: sanitizedPayloadJson,
    position: record.position,
    priority: record.priority,
    prompt: summary.prompt,
    referenceCount: summary.referenceCount,
    rejectedSessionIds: [...record.rejectedSessionIds],
    sessionId: record.sessionId,
    source: record.source,
    status: record.status,
    taskId: record.taskId,
    updatedAt: record.updatedAt,
  };
}
