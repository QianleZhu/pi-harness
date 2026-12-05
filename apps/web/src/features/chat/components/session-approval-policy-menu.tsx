"use client";

import { ChevronDown, Globe } from "@gravity-ui/icons";
import {
  AlertDialog,
  Button,
  Description,
  Dropdown,
  Label,
  Tooltip,
  useMediaQuery,
} from "@heroui/react";
import {
  ApprovalPolicy,
  type ApprovalPolicy as ApprovalPolicyValue,
  isApprovalPolicy,
} from "@pi-harness/policy/approval-policy";
import { Hand, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";

const INHERIT_GLOBAL_KEY = "inherit_global";
const FULL_ACCESS_TEXT_CLASS_NAME = "text-[color-mix(in_oklab,var(--danger)_65%,var(--warning))]";

const POLICY_OPTIONS = [
  {
    description: "修改工作区文件、执行命令和调用 MCP 工具前询问",
    icon: Hand,
    label: "请求批准",
    value: ApprovalPolicy.REQUEST_APPROVAL,
  },
  {
    description: "自动批准文件修改，命令和 MCP 工具由独立 AI 复核",
    icon: ShieldCheck,
    label: "帮我批准",
    value: ApprovalPolicy.AUTO_APPROVE,
  },
  {
    description: "自动批准工具调用；本会话命令不受沙箱限制",
    icon: ShieldAlert,
    label: "完全访问权限",
    value: ApprovalPolicy.FULL_ACCESS,
  },
] as const;

function getPolicyMeta(policy: ApprovalPolicyValue) {
  return POLICY_OPTIONS.find((option) => option.value === policy) ?? POLICY_OPTIONS[0];
}

export interface SessionApprovalPolicyMenuProps {
  globalPolicy: ApprovalPolicyValue;
  isDisabled?: boolean;
  onChange: (policy: ApprovalPolicyValue | null) => void;
  value: ApprovalPolicyValue | null;
}

export function SessionApprovalPolicyMenu({
  globalPolicy,
  isDisabled = false,
  onChange,
  value,
}: SessionApprovalPolicyMenuProps) {
  const [isFullAccessDialogOpen, setIsFullAccessDialogOpen] = useState(false);
  const isMobile = useMediaQuery("(max-width: 639px)");
  const effectivePolicy = value ?? globalPolicy;
  const effectiveMeta = getPolicyMeta(effectivePolicy);
  const globalMeta = getPolicyMeta(globalPolicy);
  const EffectiveIcon = effectiveMeta.icon;
  const isInheriting = value === null;
  const isEffectiveFullAccess = effectivePolicy === ApprovalPolicy.FULL_ACCESS;
  const triggerToneClass = isEffectiveFullAccess ? FULL_ACCESS_TEXT_CLASS_NAME : "text-foreground";
  const selectedKey = value ?? INHERIT_GLOBAL_KEY;

  const handleSelect = (next: ApprovalPolicyValue | null) => {
    if (next === value) return;
    if (next === ApprovalPolicy.FULL_ACCESS && effectivePolicy !== ApprovalPolicy.FULL_ACCESS) {
      setIsFullAccessDialogOpen(true);
      return;
    }
    onChange(next);
  };

  return (
    <>
      <Dropdown>
        <Tooltip delay={0}>
          <Button
            isIconOnly={isMobile}
            aria-label={`当前会话权限：${effectiveMeta.label}${isInheriting ? "（跟随全局）" : ""}`}
            className="gap-1.5"
            isDisabled={isDisabled}
            size="sm"
            variant="tertiary"
          >
            <EffectiveIcon
              aria-hidden
              className={`size-3.5 shrink-0 ${isEffectiveFullAccess ? FULL_ACCESS_TEXT_CLASS_NAME : "text-muted"}`}
            />
            {isMobile ? null : (
              <>
                <span className={`truncate ${triggerToneClass}`}>{effectiveMeta.label}</span>
                {isInheriting ? (
                  <span className="hidden text-xs font-normal text-muted md:inline">全局</span>
                ) : null}
                <ChevronDown aria-hidden className="size-3 shrink-0 text-muted" />
              </>
            )}
          </Button>
          <Tooltip.Content placement="bottom">
            {isInheriting
              ? `当前会话权限跟随全局（${globalMeta.label}），修改后对下一次运行生效`
              : `当前会话独立权限：${effectiveMeta.label}（修改后对下一次运行生效）`}
          </Tooltip.Content>
        </Tooltip>
        <Dropdown.Popover
          className="w-auto min-w-56 max-w-[calc(100vw-2rem)]"
          placement="bottom end"
        >
          <Dropdown.Menu
            aria-label="当前会话审批档位"
            selectedKeys={new Set([selectedKey])}
            selectionMode="single"
            onAction={(key) => {
              if (key === INHERIT_GLOBAL_KEY) {
                handleSelect(null);
                return;
              }
              if (isApprovalPolicy(key)) {
                handleSelect(key);
              }
            }}
          >
            <Dropdown.Item
              className="ps-2 pe-7"
              id={INHERIT_GLOBAL_KEY}
              textValue={`跟随全局（${globalMeta.label}）`}
            >
              <Globe aria-hidden className="size-4 shrink-0 text-muted" />
              <div className="flex min-w-0 flex-1 flex-col items-start">
                <Label>跟随全局</Label>
                <Description>当前全局：{globalMeta.label}</Description>
              </div>
              <Dropdown.ItemIndicator className="start-auto end-2" />
            </Dropdown.Item>
            {POLICY_OPTIONS.map((option) => {
              const Icon = option.icon;
              const isFullAccess = option.value === ApprovalPolicy.FULL_ACCESS;
              return (
                <Dropdown.Item
                  className="ps-2 pe-7"
                  id={option.value}
                  key={option.value}
                  textValue={option.label}
                >
                  <Icon
                    aria-hidden
                    className={`size-4 shrink-0 ${isFullAccess ? FULL_ACCESS_TEXT_CLASS_NAME : "text-muted"}`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col items-start">
                    <Label className={isFullAccess ? FULL_ACCESS_TEXT_CLASS_NAME : undefined}>
                      {option.label}
                    </Label>
                    <Description className={isFullAccess ? FULL_ACCESS_TEXT_CLASS_NAME : undefined}>
                      {option.description}
                    </Description>
                  </div>
                  <Dropdown.ItemIndicator className="start-auto end-2" />
                </Dropdown.Item>
              );
            })}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>

      <AlertDialog.Backdrop
        isOpen={isFullAccessDialogOpen}
        onOpenChange={setIsFullAccessDialogOpen}
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[420px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="warning" />
              <AlertDialog.Heading>为当前会话开启完全访问权限？</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>
                开启后，本会话下一次运行的工作区文件修改、命令执行和 MCP
                工具调用将自动批准，命令将以宿主机权限执行。内置文件工具的工作区边界以及全局 MCP
                连接隔离、信任与账号授权仍然生效。
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                取消
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  setIsFullAccessDialogOpen(false);
                  onChange(ApprovalPolicy.FULL_ACCESS);
                }}
              >
                确认开启
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
