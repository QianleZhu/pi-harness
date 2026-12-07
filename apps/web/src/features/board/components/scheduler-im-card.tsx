"use client";

import {
  ArrowRotateRight,
  ArrowUpRightFromSquare,
  Check,
  ChevronDown,
  CircleExclamation,
  Clock,
  Play,
  ShieldExclamation,
  Terminal,
  Xmark,
} from "@gravity-ui/icons";
import {
  Button,
  ButtonGroup,
  Card,
  Chip,
  Dropdown,
  Input,
  Label,
  TextField,
  toast,
} from "@heroui/react";
import {
  ApprovalDecision,
  type ApprovalResponseDecision,
} from "@pi-harness/agent-runtime/harness-event";
import type { UserInputSubmission } from "@pi-harness/agent-runtime/user-input";
import { useEffect, useMemo, useState } from "react";
import { abortSessionRun, resolveToolApproval, resolveUserInput, UserInputCard } from "../../chat";
import type { SchedulerMessage } from "../api/scheduler-api";
import { BoardTaskStatus, SchedulerCardKind, SchedulerCardStatus } from "../constants/board-task";
import {
  formatCountdownMs,
  parseInputRequestPayload,
  readNumberField,
  readSessionHighlights,
  readStringField,
} from "../utils/board-format";
import { BoardTaskStatusChip } from "./board-task-status-chip";

const TERMINAL_STATUS_LABELS: Record<Exclude<SchedulerCardStatus, "active">, string> = {
  [SchedulerCardStatus.DISMISSED]: "已忽略",
  [SchedulerCardStatus.EXPIRED]: "已过期",
  [SchedulerCardStatus.RESOLVED]: "已处理",
};

export interface SchedulerImCardProps {
  message: SchedulerMessage;
  onConfirmTask: (taskId: string) => Promise<void>;
  onDismissCard: (messageId: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onReopenTask: (taskId: string, prompt: string) => Promise<void>;
  onResumeQueue: () => Promise<void>;
  onRetryTask: (taskId: string) => Promise<void>;
}

function CardStatusBadge({ status }: { status: SchedulerCardStatus | null }) {
  if (!status || status === SchedulerCardStatus.ACTIVE) return null;
  const color =
    status === SchedulerCardStatus.RESOLVED
      ? "success"
      : status === SchedulerCardStatus.EXPIRED
        ? "warning"
        : "default";
  return (
    <Chip className="h-5 min-h-5 px-1.5 text-[11px]" color={color} size="sm" variant="soft">
      {TERMINAL_STATUS_LABELS[status]}
    </Chip>
  );
}

function ApprovalRequestCard({
  isActive,
  message,
  onOpenTask,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onOpenTask: (taskId: string) => void;
}) {
  const payload = message.cardPayload;
  const approvalId = readStringField(payload, "approvalId");
  const sessionId = readStringField(payload, "sessionId");
  const runId = readStringField(payload, "runId");
  const toolName = readStringField(payload, "toolName") ?? "工具调用";
  const target = readStringField(payload, "target") ?? "";
  const risk = readStringField(payload, "risk") ?? "";
  const summary = readStringField(payload, "summary") ?? message.text;
  const taskId = readStringField(payload, "taskId");
  const taskTitle = readStringField(payload, "taskTitle");
  const expiresAt = readNumberField(payload, "expiresAt");
  const decision = readStringField(payload, "decision");

  const [now, setNow] = useState(() => Date.now());
  const [pendingDecision, setPendingDecision] = useState<ApprovalResponseDecision | null>(null);

  useEffect(() => {
    if (!isActive || expiresAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [expiresAt, isActive]);

  const remainingMs = expiresAt === null ? null : Math.max(0, expiresAt - now);
  const isLocallyExpired = remainingMs !== null && remainingMs <= 0;
  const canAct =
    isActive && !isLocallyExpired && approvalId !== null && sessionId !== null && runId !== null;

  const handleDecision = (nextDecision: ApprovalResponseDecision) => {
    if (!approvalId || !sessionId || !runId || pendingDecision !== null) return;
    setPendingDecision(nextDecision);
    void resolveToolApproval(sessionId, runId, approvalId, nextDecision)
      .catch((error: unknown) => {
        toast.danger(error instanceof Error ? error.message : "提交审批结果失败");
      })
      .finally(() => {
        setPendingDecision(null);
      });
  };

  return (
    <Card className="w-full gap-2.5 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal aria-hidden className="size-4 shrink-0 text-warning" />
          <Card.Title className="truncate text-sm font-medium">
            {taskTitle ? `${taskTitle} · ${toolName}` : toolName}
          </Card.Title>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isActive && remainingMs !== null ? (
            <Chip
              className="h-5 min-h-5 px-1.5 text-[11px] tabular-nums"
              color={remainingMs < 60_000 ? "danger" : "warning"}
              size="sm"
              variant="soft"
            >
              <Clock aria-hidden className="size-3" />
              {isLocallyExpired ? "已超时" : formatCountdownMs(remainingMs)}
            </Chip>
          ) : (
            <CardStatusBadge status={message.cardStatus} />
          )}
        </div>
      </Card.Header>

      <Card.Content className="gap-1.5 p-0">
        <code className="block max-h-36 overflow-auto rounded-xl bg-surface-secondary px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap text-foreground">
          {summary}
        </code>
        {target || risk ? (
          <p className="text-xs text-muted">
            {target ? `目标：${target}` : ""}
            {target && risk ? " · " : ""}
            {risk}
          </p>
        ) : null}
        {!isActive && decision ? <p className="text-xs text-muted">处理结果：{decision}</p> : null}
      </Card.Content>

      <Card.Footer className="flex-wrap items-center justify-between gap-2 p-0 pt-1">
        {taskId ? (
          <Button size="sm" variant="ghost" onPress={() => onOpenTask(taskId)}>
            查看任务
            <ArrowUpRightFromSquare aria-hidden className="size-3.5" />
          </Button>
        ) : (
          <span />
        )}
        {canAct ? (
          <div className="flex items-center gap-1.5">
            <Button
              isDisabled={pendingDecision !== null}
              isPending={pendingDecision === ApprovalDecision.REJECTED}
              size="sm"
              variant="tertiary"
              onPress={() => handleDecision(ApprovalDecision.REJECTED)}
            >
              拒绝
            </Button>
            <ButtonGroup isDisabled={pendingDecision !== null} size="sm" variant="primary">
              <Button
                isPending={
                  pendingDecision !== null && pendingDecision !== ApprovalDecision.REJECTED
                }
                onPress={() => handleDecision(ApprovalDecision.APPROVED)}
              >
                允许一次
              </Button>
              <Dropdown>
                <Button aria-label="选择允许范围" isIconOnly size="sm" variant="primary">
                  <ButtonGroup.Separator />
                  <ChevronDown aria-hidden className="size-3.5" />
                </Button>
                <Dropdown.Popover placement="top end">
                  <Dropdown.Menu
                    aria-label="允许范围"
                    onAction={(key) => {
                      if (key === ApprovalDecision.APPROVED_SESSION) {
                        handleDecision(ApprovalDecision.APPROVED_SESSION);
                      } else if (key === ApprovalDecision.APPROVED_SIMILAR) {
                        handleDecision(ApprovalDecision.APPROVED_SIMILAR);
                      }
                    }}
                  >
                    <Dropdown.Item id={ApprovalDecision.APPROVED_SESSION} textValue="本次会话允许">
                      <Label>本次会话允许</Label>
                    </Dropdown.Item>
                    <Dropdown.Item id={ApprovalDecision.APPROVED_SIMILAR} textValue="允许类似操作">
                      <Label>允许类似操作</Label>
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            </ButtonGroup>
          </div>
        ) : null}
      </Card.Footer>
    </Card>
  );
}

function InputRequestCard({
  isActive,
  message,
  onOpenTask,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onOpenTask: (taskId: string) => void;
}) {
  const parsed = useMemo(
    () => parseInputRequestPayload(message.cardPayload),
    [message.cardPayload],
  );
  const taskId = parsed?.taskId ?? readStringField(message.cardPayload, "taskId");
  const taskTitle = parsed?.taskTitle ?? readStringField(message.cardPayload, "taskTitle");

  if (isActive && parsed) {
    return (
      <div className="w-full space-y-1.5">
        {taskTitle && taskId ? (
          <div className="flex items-center justify-between px-1 text-xs text-muted">
            <span>任务「{taskTitle}」等待你的回复</span>
            <Button size="sm" variant="ghost" onPress={() => onOpenTask(taskId)}>
              查看任务
            </Button>
          </div>
        ) : null}
        <UserInputCard
          {...(taskTitle ? { agentName: taskTitle } : {})}
          request={parsed.request}
          onCancel={async () => {
            await abortSessionRun(parsed.sessionId, parsed.runId);
          }}
          onResolve={async (submission: UserInputSubmission) => {
            await resolveUserInput(parsed.sessionId, parsed.runId, parsed.inputId, submission);
          }}
        />
      </div>
    );
  }

  return (
    <Card className="w-full gap-2 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <Card.Title className="truncate text-sm font-medium">
          {taskTitle ? `${taskTitle} · 等待回复` : "任务提问"}
        </Card.Title>
        <CardStatusBadge status={message.cardStatus} />
      </Card.Header>
      <Card.Content className="p-0 text-xs text-muted">{message.text}</Card.Content>
    </Card>
  );
}

function TaskConfirmationCard({
  isActive,
  message,
  onConfirmTask,
  onOpenTask,
  onReopenTask,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onConfirmTask: (taskId: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onReopenTask: (taskId: string, prompt: string) => Promise<void>;
}) {
  const payload = message.cardPayload;
  const taskId = readStringField(payload, "taskId") ?? message.cardRefId;
  const taskTitle = readStringField(payload, "taskTitle") ?? "任务验收";
  const summary = readStringField(payload, "summary");
  const highlights = useMemo(() => readSessionHighlights(payload), [payload]);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isReopenOpen, setIsReopenOpen] = useState(false);
  const [reopenPrompt, setReopenPrompt] = useState("");
  const [isReopening, setIsReopening] = useState(false);

  const handleConfirm = () => {
    if (!taskId || isConfirming) return;
    setIsConfirming(true);
    void onConfirmTask(taskId)
      .catch((error: unknown) => {
        toast.danger(error instanceof Error ? error.message : "确认完成失败");
      })
      .finally(() => setIsConfirming(false));
  };

  const handleReopen = () => {
    const trimmed = reopenPrompt.trim();
    if (!taskId || !trimmed || isReopening) return;
    setIsReopening(true);
    void onReopenTask(taskId, trimmed)
      .then(() => {
        setIsReopenOpen(false);
        setReopenPrompt("");
      })
      .catch((error: unknown) => {
        toast.danger(error instanceof Error ? error.message : "打回修改失败");
      })
      .finally(() => setIsReopening(false));
  };

  return (
    <Card className="w-full gap-2.5 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <div className="flex min-w-0 items-center gap-2">
          <Check aria-hidden className="size-4 shrink-0 text-success" />
          <Card.Title className="truncate text-sm font-medium">{taskTitle}</Card.Title>
        </div>
        {isActive ? (
          <BoardTaskStatusChip
            className="h-5 min-h-5 px-1.5 text-[11px]"
            status={BoardTaskStatus.CONFIRMATION}
          />
        ) : (
          <CardStatusBadge status={message.cardStatus} />
        )}
      </Card.Header>

      {summary ? (
        <Card.Content className="gap-2 p-0">
          <p className="text-xs leading-5 text-muted">{summary}</p>
          {highlights.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {highlights.map((item) => (
                <Chip
                  className="h-5 min-h-5 text-[11px]"
                  key={item.sessionId}
                  size="sm"
                  variant="soft"
                >
                  {item.roleLabel ?? item.sessionId.slice(0, 8)}
                  {item.changedFileCount > 0 ? ` · ${item.changedFileCount} 文件` : ""}
                </Chip>
              ))}
            </div>
          ) : null}
        </Card.Content>
      ) : null}

      {isActive && isReopenOpen ? (
        <div className="flex flex-col gap-2 rounded-xl bg-surface-secondary p-2.5">
          <TextField value={reopenPrompt} variant="secondary" onChange={setReopenPrompt}>
            <Label className="text-xs">修改意见</Label>
            <Input
              placeholder="输入需要调整的具体要求…"
              onKeyDown={(event) => {
                if (event.key === "Enter" && reopenPrompt.trim()) {
                  event.preventDefault();
                  handleReopen();
                }
              }}
            />
          </TextField>
          <div className="flex justify-end gap-1.5">
            <Button
              isDisabled={isReopening}
              size="sm"
              variant="ghost"
              onPress={() => setIsReopenOpen(false)}
            >
              取消
            </Button>
            <Button
              isDisabled={!reopenPrompt.trim()}
              isPending={isReopening}
              size="sm"
              variant="primary"
              onPress={handleReopen}
            >
              提交打回
            </Button>
          </div>
        </div>
      ) : null}

      <Card.Footer className="flex-wrap items-center justify-between gap-2 p-0 pt-1">
        {taskId ? (
          <Button size="sm" variant="ghost" onPress={() => onOpenTask(taskId)}>
            查看详情
            <ArrowUpRightFromSquare aria-hidden className="size-3.5" />
          </Button>
        ) : (
          <span />
        )}
        {isActive && taskId ? (
          <div className="flex items-center gap-1.5">
            <Button
              isDisabled={isConfirming || isReopening}
              size="sm"
              variant="tertiary"
              onPress={() => setIsReopenOpen((open) => !open)}
            >
              打回修改
            </Button>
            <Button
              isDisabled={isReopening}
              isPending={isConfirming}
              size="sm"
              variant="primary"
              onPress={handleConfirm}
            >
              确认完成
            </Button>
          </div>
        ) : null}
      </Card.Footer>
    </Card>
  );
}

function TaskFailureCard({
  isActive,
  message,
  onDismissCard,
  onOpenTask,
  onRetryTask,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onDismissCard: (messageId: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onRetryTask: (taskId: string) => Promise<void>;
}) {
  const payload = message.cardPayload;
  const taskId = readStringField(payload, "taskId") ?? message.cardRefId;
  const taskTitle = readStringField(payload, "taskTitle") ?? "任务异常";
  const summary = readStringField(payload, "summary");
  const [isRetrying, setIsRetrying] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  return (
    <Card className="w-full gap-2.5 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <div className="flex min-w-0 items-center gap-2">
          <CircleExclamation aria-hidden className="size-4 shrink-0 text-danger" />
          <Card.Title className="truncate text-sm font-medium">{taskTitle}</Card.Title>
        </div>
        {isActive ? (
          <BoardTaskStatusChip
            className="h-5 min-h-5 px-1.5 text-[11px]"
            status={BoardTaskStatus.WAITING}
          />
        ) : (
          <CardStatusBadge status={message.cardStatus} />
        )}
      </Card.Header>
      {summary ? (
        <Card.Content className="p-0 text-xs leading-5 text-muted">{summary}</Card.Content>
      ) : null}
      <Card.Footer className="flex-wrap items-center justify-between gap-2 p-0 pt-1">
        {taskId ? (
          <Button size="sm" variant="ghost" onPress={() => onOpenTask(taskId)}>
            查看详情
            <ArrowUpRightFromSquare aria-hidden className="size-3.5" />
          </Button>
        ) : (
          <span />
        )}
        {isActive ? (
          <div className="flex items-center gap-1.5">
            <Button
              isDisabled={isRetrying}
              isPending={isDismissing}
              size="sm"
              variant="ghost"
              onPress={() => {
                setIsDismissing(true);
                void onDismissCard(message.id)
                  .catch((error: unknown) => {
                    toast.danger(error instanceof Error ? error.message : "忽略失败");
                  })
                  .finally(() => setIsDismissing(false));
              }}
            >
              忽略
            </Button>
            {taskId ? (
              <Button
                isDisabled={isDismissing}
                isPending={isRetrying}
                size="sm"
                variant="secondary"
                onPress={() => {
                  setIsRetrying(true);
                  void onRetryTask(taskId)
                    .catch((error: unknown) => {
                      toast.danger(error instanceof Error ? error.message : "重试任务失败");
                    })
                    .finally(() => setIsRetrying(false));
                }}
              >
                <ArrowRotateRight aria-hidden className="size-3.5" />
                重试
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card.Footer>
    </Card>
  );
}

function QueuePausedCard({
  isActive,
  message,
  onDismissCard,
  onResumeQueue,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onDismissCard: (messageId: string) => Promise<void>;
  onResumeQueue: () => Promise<void>;
}) {
  const pausedCount = readNumberField(message.cardPayload, "pausedCount");
  const [isResuming, setIsResuming] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  return (
    <Card className="w-full gap-2 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldExclamation aria-hidden className="size-4 shrink-0 text-warning" />
          <Card.Title className="text-sm font-medium">重启后队列已暂停</Card.Title>
        </div>
        <CardStatusBadge status={message.cardStatus} />
      </Card.Header>
      <Card.Content className="p-0 text-xs leading-5 text-muted">
        {pausedCount !== null
          ? `检测到 ${pausedCount} 条重启前待执行消息，已暂停自动发车。确认后可一键恢复。`
          : message.text}
      </Card.Content>
      {isActive ? (
        <Card.Footer className="justify-end gap-1.5 p-0 pt-1">
          <Button
            isDisabled={isResuming}
            isPending={isDismissing}
            size="sm"
            variant="ghost"
            onPress={() => {
              setIsDismissing(true);
              void onDismissCard(message.id)
                .catch((error: unknown) => {
                  toast.danger(error instanceof Error ? error.message : "忽略失败");
                })
                .finally(() => setIsDismissing(false));
            }}
          >
            忽略
          </Button>
          <Button
            isDisabled={isDismissing}
            isPending={isResuming}
            size="sm"
            variant="primary"
            onPress={() => {
              setIsResuming(true);
              void onResumeQueue()
                .catch((error: unknown) => {
                  toast.danger(error instanceof Error ? error.message : "恢复队列失败");
                })
                .finally(() => setIsResuming(false));
            }}
          >
            <Play aria-hidden className="size-3.5" />
            全部恢复
          </Button>
        </Card.Footer>
      ) : null}
    </Card>
  );
}

function GenericTaskCard({
  isActive,
  message,
  onDismissCard,
  onOpenTask,
}: {
  isActive: boolean;
  message: SchedulerMessage;
  onDismissCard: (messageId: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
}) {
  const taskId = readStringField(message.cardPayload, "taskId") ?? message.cardRefId;
  const taskTitle = readStringField(message.cardPayload, "taskTitle");
  const summary = readStringField(message.cardPayload, "summary") ?? message.text;
  const [isDismissing, setIsDismissing] = useState(false);

  return (
    <Card className="w-full gap-2 rounded-2xl border border-separator/80 bg-surface p-3.5 shadow-none">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <Card.Title className="truncate text-sm font-medium">
          {message.cardKind === SchedulerCardKind.HANDBACK_ESCALATION
            ? `任务转交提醒${taskTitle ? ` · ${taskTitle}` : ""}`
            : `派发回执${taskTitle ? ` · ${taskTitle}` : ""}`}
        </Card.Title>
        <CardStatusBadge status={message.cardStatus} />
      </Card.Header>
      <Card.Content className="p-0 text-xs leading-5 text-muted">{summary}</Card.Content>
      <Card.Footer className="items-center justify-between gap-2 p-0 pt-1">
        {taskId ? (
          <Button size="sm" variant="ghost" onPress={() => onOpenTask(taskId)}>
            查看详情
            <ArrowUpRightFromSquare aria-hidden className="size-3.5" />
          </Button>
        ) : (
          <span />
        )}
        {isActive ? (
          <Button
            isPending={isDismissing}
            size="sm"
            variant="ghost"
            onPress={() => {
              setIsDismissing(true);
              void onDismissCard(message.id)
                .catch((error: unknown) => {
                  toast.danger(error instanceof Error ? error.message : "忽略失败");
                })
                .finally(() => setIsDismissing(false));
            }}
          >
            <Xmark aria-hidden className="size-3.5" />
            忽略
          </Button>
        ) : null}
      </Card.Footer>
    </Card>
  );
}

export function SchedulerImCard({
  message,
  onConfirmTask,
  onDismissCard,
  onOpenTask,
  onReopenTask,
  onResumeQueue,
  onRetryTask,
}: SchedulerImCardProps) {
  if (!message.cardKind) return null;
  const isActive = message.cardStatus === SchedulerCardStatus.ACTIVE;

  switch (message.cardKind) {
    case SchedulerCardKind.APPROVAL_REQUEST:
      return <ApprovalRequestCard isActive={isActive} message={message} onOpenTask={onOpenTask} />;
    case SchedulerCardKind.INPUT_REQUEST:
      return <InputRequestCard isActive={isActive} message={message} onOpenTask={onOpenTask} />;
    case SchedulerCardKind.TASK_CONFIRMATION:
      return (
        <TaskConfirmationCard
          isActive={isActive}
          message={message}
          onConfirmTask={onConfirmTask}
          onOpenTask={onOpenTask}
          onReopenTask={onReopenTask}
        />
      );
    case SchedulerCardKind.TASK_FAILURE:
      return (
        <TaskFailureCard
          isActive={isActive}
          message={message}
          onDismissCard={onDismissCard}
          onOpenTask={onOpenTask}
          onRetryTask={onRetryTask}
        />
      );
    case SchedulerCardKind.QUEUE_PAUSED_NOTICE:
      return (
        <QueuePausedCard
          isActive={isActive}
          message={message}
          onDismissCard={onDismissCard}
          onResumeQueue={onResumeQueue}
        />
      );
    case SchedulerCardKind.DISPATCH_RECEIPT:
    case SchedulerCardKind.HANDBACK_ESCALATION:
      return (
        <GenericTaskCard
          isActive={isActive}
          message={message}
          onDismissCard={onDismissCard}
          onOpenTask={onOpenTask}
        />
      );
  }
}
