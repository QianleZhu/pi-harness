"use client";

import { AppLayout, Navbar, Sidebar } from "@agile-avocation/ui-pro";
import { ArrowLeft, Magnifier as Search } from "@gravity-ui/icons";
import { Button, Kbd, Tooltip } from "@heroui/react";
import { memo } from "react";
import type { ChatPageKind } from "../data/chat";
import { CHAT_NAVBAR_ACTIONS_ID } from "./chat-navbar-actions";
import { ChatViewToggle } from "./chat-view-toggle";

const NAV_TITLES: Record<Exclude<ChatPageKind, "thread">, { title: string; subtitle: string }> = {
  board: {
    subtitle: "调度对话、轨迹追踪与长期记忆",
    title: "任务中心",
  },
  new: { subtitle: "开始一段全新的对话", title: "新对话" },
};

export interface ChatNavbarProps {
  pageKind: ChatPageKind;
  sessionTitle?: string;
  onBackToNewChat?: (() => void) | undefined;
  onSearch?: (() => void) | undefined;
}

export const ChatNavbar = memo(function ChatNavbar({
  pageKind,
  sessionTitle,
  onBackToNewChat,
  onSearch,
}: ChatNavbarProps) {
  const isBoard = pageKind === "board";
  const isThread = pageKind === "thread";
  const navTitle = isThread ? null : NAV_TITLES[pageKind];

  return (
    <Navbar maxWidth="full">
      <Navbar.Header data-tauri-drag-region>
        {isBoard ? (
          <Tooltip delay={0}>
            <Button
              isIconOnly
              aria-label="返回新对话"
              size="sm"
              variant="tertiary"
              {...(onBackToNewChat ? { onPress: onBackToNewChat } : {})}
            >
              <ArrowLeft aria-hidden className="size-4" />
            </Button>
            <Tooltip.Content placement="bottom">返回新对话</Tooltip.Content>
          </Tooltip>
        ) : (
          <>
            <AppLayout.MenuToggle aria-label="打开导航" tooltip="打开导航" />
            <Sidebar.Trigger aria-label="切换侧边栏" />
          </>
        )}
        <div className="flex min-w-0 items-center gap-3">
          {navTitle ? (
            <div className="flex min-w-0 flex-col">
              <h1 className="truncate text-sm font-semibold text-foreground sm:text-base">
                {navTitle.title}
              </h1>
              <span className="truncate text-xs text-muted">{navTitle.subtitle}</span>
            </div>
          ) : null}
          {isThread && sessionTitle ? (
            <h1
              className="hidden min-w-0 truncate text-sm font-semibold text-foreground sm:block sm:text-base"
              title={sessionTitle}
            >
              {sessionTitle}
            </h1>
          ) : null}
          {isThread ? <ChatViewToggle /> : null}
        </div>
        <Navbar.Spacer />
        <div className="flex items-center gap-2">
          <div className="contents" id={CHAT_NAVBAR_ACTIONS_ID} />
          {!isBoard ? (
            <Tooltip delay={0}>
              <Button
                aria-label="搜索对话"
                size="sm"
                variant="tertiary"
                {...(onSearch ? { onPress: onSearch } : {})}
              >
                <Search className="size-4" />
                <span className="hidden sm:inline">搜索</span>
              </Button>
              <Tooltip.Content placement="bottom">
                <div className="flex items-center gap-2 text-xs">
                  <span>搜索对话</span>
                  <Kbd className="text-[10px]">⌘K</Kbd>
                </div>
              </Tooltip.Content>
            </Tooltip>
          ) : null}
        </div>
      </Navbar.Header>
    </Navbar>
  );
});
