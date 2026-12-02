"use client";

// 保持流式预览的 iframe 稳定，在最终文档就绪后开启受控交互。
import { TextShimmer } from "@agile-avocation/ui-pro";
import { ArrowRotateLeft, Code } from "@gravity-ui/icons";
import { Button, Card, Spinner, Tabs, toast } from "@heroui/react";
import { clampSandboxHeight } from "@pi-harness/agent-runtime/generative-ui";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AssistantCodeBlock } from "../assistant-code-block";
import { extractCompleteStyles, processPartialHtml } from "./process-partial-html";
import { getCachedSandboxHeight, setCachedSandboxHeight } from "./sandbox-height-cache";
import {
  buildFinalSandboxSrcDoc,
  buildPreviewSandboxSrcDoc,
  buildSandboxThemeCss,
  createSandboxToken,
  parseSandboxClientMessage,
  readHostSandboxThemeTokens,
  SANDBOX_BRIDGE_CHANNEL,
  SandboxBridgeMethod,
  SandboxClientMessageType,
  SandboxHostMessageType,
} from "./sandbox-html-builder";

const THROTTLE_MS = 250;
const READY_TIMEOUT_MS = 15_000;
const READY_TIMEOUT_ERROR = "沙箱加载超时，请重新运行。";

export interface SandboxUiProps {
  cacheKey: string;
  css?: string;
  cssComplete?: boolean;
  html?: string;
  htmlComplete?: boolean;
  initialHeight: number;
  isStreaming?: boolean;
  jsExpressions?: readonly string[];
  jsFunctions?: string;
  onSendPrompt?: (prompt: string) => Promise<void>;
  stageText?: string;
  title: string;
}

type SandboxFinalState =
  | { error?: string; status: "pending" }
  | { error?: string; status: "rendered" }
  | { error: string; status: "failed" };

interface SandboxSourceSection {
  readonly code: string;
  readonly id: string;
  readonly label: string;
  readonly language: string;
}

function SandboxSourceInspector({
  css,
  html,
  jsExpressions,
  jsFunctions,
}: {
  css?: string;
  html?: string;
  jsExpressions?: readonly string[];
  jsFunctions?: string;
}) {
  const sections = useMemo<readonly SandboxSourceSection[]>(() => {
    const items: SandboxSourceSection[] = [];
    if (html?.trim()) {
      items.push({ code: html, id: "html", label: "HTML", language: "html" });
    }
    if (css?.trim()) {
      items.push({ code: css, id: "css", label: "CSS", language: "css" });
    }
    const jsCombined = [jsFunctions, ...(jsExpressions ?? [])].filter(Boolean).join("\n\n").trim();
    if (jsCombined) {
      items.push({ code: jsCombined, id: "js", label: "JavaScript", language: "javascript" });
    }
    return items;
  }, [css, html, jsExpressions, jsFunctions]);

  const firstId = sections[0]?.id ?? "html";
  const [selectedTab, setSelectedTab] = useState(firstId);
  const effectiveTab = sections.some((section) => section.id === selectedTab)
    ? selectedTab
    : firstId;
  const activeSection = sections.find((section) => section.id === effectiveTab) ?? sections[0];

  if (!activeSection) return null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {sections.length > 1 ? (
        <Tabs
          className="w-full"
          selectedKey={effectiveTab}
          variant="secondary"
          onSelectionChange={(key) => {
            if (typeof key === "string") setSelectedTab(key);
          }}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label="沙箱源码分类">
              {sections.map((section) => (
                <Tabs.Tab id={section.id} key={section.id}>
                  {section.label}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      ) : null}
      {/* 面板内容独立于 Tabs 之外渲染，避免 React Aria Collection 上下文冲突 */}
      <div className="max-h-80 overflow-auto rounded-xl" role="tabpanel">
        <AssistantCodeBlock code={activeSection.code} language={activeSection.language} />
      </div>
    </div>
  );
}

/** 交接时保留预览及其高度，最终 iframe 初始化完成后再替换可见内容。 */
export const SandboxUi = memo(function SandboxUi(props: SandboxUiProps) {
  const { css, cssComplete, html, htmlComplete, isStreaming, stageText, title } = props;
  const [attempt, setAttempt] = useState(0);
  const [isSourceVisible, setIsSourceVisible] = useState(false);
  const [finalState, setFinalState] = useState<SandboxFinalState>({ status: "pending" });
  const [previewError, setPreviewError] = useState<string>();
  const lastPreview = useRef<SandboxUiProps | null>(null);

  const isFinal = !isStreaming;
  const canRenderFinal = isFinal && Boolean(html) && Boolean(htmlComplete);
  const hasRendered = isFinal && finalState.status === "rendered";

  // 严格门控：仅在 CSS 闭合且清洗后的 body 非空时才开启流式预览，避免乱序输出闪出裸 HTML 或空白预览。
  const hasRenderablePreview = useMemo(() => {
    if (!isStreaming || !cssComplete || !html) return false;
    return processPartialHtml(html).trim().length > 0;
  }, [cssComplete, html, isStreaming]);

  useLayoutEffect(() => {
    if (isStreaming) {
      lastPreview.current = hasRenderablePreview ? props : null;
    }
  }, [hasRenderablePreview, isStreaming, props]);

  const handleRendered = useCallback(() => {
    lastPreview.current = null;
    setFinalState((current) => ({
      status: "rendered",
      ...("error" in current && current.error ? { error: current.error } : {}),
    }));
  }, []);

  const handleFinalError = useCallback((error: string, fatal = true) => {
    setFinalState((current) => {
      if (current.status === "rendered") return { ...current, error };
      if (!fatal) return { ...current, error };
      return { status: "failed", error };
    });
  }, []);

  const handleRerun = useCallback(() => {
    setFinalState({ status: "pending" });
    setAttempt((value) => value + 1);
  }, []);

  const preview = isStreaming ? (hasRenderablePreview ? props : null) : lastPreview.current;
  const cachedHeight = getCachedSandboxHeight(props.cacheKey);
  // 历史回看或重跑命中高度缓存时直接按上次实测高度占位，避免 isPending 阶段先塌缩到 240px 再弹回；
  // 仅首次流式生成且尚无预览与缓存时，将加载占位封顶在 240px。
  const pendingPlaceholderHeight =
    cachedHeight ??
    (isStreaming ? Math.min(props.initialHeight, 240) : clampSandboxHeight(props.initialHeight));
  const isLoading = isStreaming || (canRenderFinal && finalState.status === "pending");
  const error = isStreaming
    ? previewError
    : canRenderFinal
      ? finalState.error
      : "沙箱参数无效，无法渲染。";

  return (
    <Card className="w-full gap-0 overflow-hidden p-0" variant="secondary">
      <Card.Header className="flex-row items-center gap-2 px-4 py-3">
        <Code aria-hidden className="size-4 shrink-0 text-accent" />
        <Card.Title className="min-w-0 flex-1 truncate text-sm font-medium">{title}</Card.Title>
        {isStreaming ? (
          <TextShimmer className="ml-auto shrink-0 text-xs leading-none">
            {stageText ?? "正在生成界面…"}
          </TextShimmer>
        ) : canRenderFinal ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              aria-expanded={isSourceVisible}
              size="sm"
              variant="ghost"
              onPress={() => setIsSourceVisible((visible) => !visible)}
            >
              {isSourceVisible ? "收起源码" : "查看源码"}
            </Button>
            <Button size="sm" variant="ghost" onPress={handleRerun}>
              <ArrowRotateLeft aria-hidden className="size-3.5" />
              重新运行
            </Button>
          </div>
        ) : null}
      </Card.Header>
      <Card.Content className="flex flex-col gap-2 px-4 pb-4">
        <div
          className="relative isolate overflow-hidden rounded-xl bg-surface"
          style={!preview && !hasRendered ? { minHeight: pendingPlaceholderHeight } : undefined}
        >
          {preview && !hasRendered ? (
            <SandboxFrame key="preview" {...preview} onError={setPreviewError} />
          ) : null}
          {canRenderFinal && finalState.status !== "failed" ? (
            <SandboxFrame
              key={`final:${attempt}`}
              {...props}
              isPending={!hasRendered}
              onError={handleFinalError}
              onRendered={handleRendered}
            />
          ) : null}
          {isLoading ? (
            <div
              className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-surface/55 px-3 text-xs text-foreground"
              role="status"
            >
              <Spinner className="motion-reduce:hidden" size="sm" />
              {isStreaming ? (stageText ?? "正在生成界面…") : "正在准备交互…"}
            </div>
          ) : null}
        </div>
        {error ? (
          <p className="break-words text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {canRenderFinal && isSourceVisible ? (
          <SandboxSourceInspector
            {...(css === undefined ? {} : { css })}
            {...(html === undefined ? {} : { html })}
            {...(props.jsExpressions === undefined ? {} : { jsExpressions: props.jsExpressions })}
            {...(props.jsFunctions === undefined ? {} : { jsFunctions: props.jsFunctions })}
          />
        ) : null}
      </Card.Content>
    </Card>
  );
});

interface SandboxFrameProps extends SandboxUiProps {
  isPending?: boolean;
  onError: (error: string, fatal?: boolean) => void;
  onRendered?: () => void;
}

/** 接收高度、运行状态和白名单请求，向当前文档发送预览、主题或最终脚本。 */
function SandboxFrame({
  cacheKey,
  css,
  cssComplete,
  html = "",
  htmlComplete,
  initialHeight,
  isPending = false,
  isStreaming,
  jsExpressions,
  jsFunctions,
  onError,
  onRendered,
  onSendPrompt,
  title,
}: SandboxFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [token] = useState(createSandboxToken);
  const [srcDoc] = useState(() => {
    const themeTokens = readHostSandboxThemeTokens();
    return isStreaming
      ? buildPreviewSandboxSrcDoc({ themeTokens, token })
      : buildFinalSandboxSrcDoc({
          ...(css === undefined ? {} : { css }),
          html,
          themeTokens,
          token,
        });
  });
  const [reportedHeight, setReportedHeight] = useState<number>();
  const [isReady, setIsReady] = useState(false);
  const promptHandler = useRef(onSendPrompt);
  const hasSentExecRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastPreview = useRef<
    { css: string; cssComplete: boolean; html: string; htmlComplete: boolean } | undefined
  >(undefined);
  const pendingPreview = useRef(lastPreview.current);

  useLayoutEffect(() => {
    promptHandler.current = onSendPrompt;
  }, [onSendPrompt]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const target = frame?.contentWindow;
    if (!frame || !target) return;
    let isMounted = true;
    let hasRendered = false;
    const readyTimeout = setTimeout(() => onError(READY_TIMEOUT_ERROR, true), READY_TIMEOUT_MS);

    // 实例令牌区分重跑，窗口来源与 opaque origin 区分其他 iframe 和宿主。
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== target || event.origin !== "null") return;
      const message = parseSandboxClientMessage(event.data, token);
      if (!message) return;
      switch (message.type) {
        case SandboxClientMessageType.READY:
          if (isStreaming) clearTimeout(readyTimeout);
          setIsReady(true);
          break;
        case SandboxClientMessageType.RENDERED:
          if (isStreaming || hasRendered) return;
          hasRendered = true;
          clearTimeout(readyTimeout);
          setCachedSandboxHeight(cacheKey, message.height);
          setReportedHeight(message.height);
          onRendered?.();
          break;
        case SandboxClientMessageType.RESIZE:
          if (hasRendered) setCachedSandboxHeight(cacheKey, message.height);
          setReportedHeight(message.height);
          break;
        case SandboxClientMessageType.ERROR:
          if (message.fatal && !hasRendered) clearTimeout(readyTimeout);
          onError(message.message || "沙箱脚本执行异常", message.fatal);
          break;
        case SandboxClientMessageType.CALL: {
          if (!hasRendered) return;
          // 沙箱内已校验 userActivation；宿主校验当前焦点归属该 iframe，避免跨帧异步回调误拦截。
          const perform = async () => {
            if (document.activeElement !== frame) {
              throw new Error("请在沙箱内操作后再调用宿主功能");
            }
            if (message.method === SandboxBridgeMethod.COPY_TEXT) {
              await navigator.clipboard.writeText(message.arg);
              toast.success("已复制到剪贴板");
            } else {
              const send = promptHandler.current;
              if (!send) throw new Error("当前会话无法发送消息");
              await send(message.arg);
            }
          };
          const reply = (ok: boolean, error?: string) => {
            if (!isMounted) return;
            target.postMessage(
              {
                channel: SANDBOX_BRIDGE_CHANNEL,
                token,
                type: SandboxHostMessageType.CALL_RESULT,
                requestId: message.requestId,
                ok,
                error,
              },
              "*",
            );
          };
          void perform().then(
            () => reply(true),
            (err: unknown) =>
              reply(false, err instanceof Error && err.message ? err.message : "宿主操作失败"),
          );
          break;
        }
      }
    };

    window.addEventListener("message", receive);
    return () => {
      isMounted = false;
      clearTimeout(readyTimeout);
      window.removeEventListener("message", receive);
    };
  }, [cacheKey, isStreaming, onError, onRendered, token]);

  useEffect(() => {
    if (!isReady) return;
    const updateTheme = () => {
      frameRef.current?.contentWindow?.postMessage(
        {
          channel: SANDBOX_BRIDGE_CHANNEL,
          token,
          type: SandboxHostMessageType.THEME_UPDATE,
          css: buildSandboxThemeCss(readHostSandboxThemeTokens()),
        },
        "*",
      );
    };
    updateTheme();
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style"],
    });
    return () => observer.disconnect();
  }, [isReady, token]);

  useEffect(() => {
    if (!isReady || isStreaming || hasSentExecRef.current) return;
    hasSentExecRef.current = true;
    frameRef.current?.contentWindow?.postMessage(
      {
        channel: SANDBOX_BRIDGE_CHANNEL,
        token,
        type: SandboxHostMessageType.FINAL_EXEC,
        scripts: [jsFunctions, ...(jsExpressions ?? [])].filter(Boolean),
      },
      "*",
    );
  }, [isReady, isStreaming, jsFunctions, jsExpressions, token]);

  useEffect(() => {
    if (!isReady || !isStreaming || !cssComplete) return;
    const previous = lastPreview.current;
    const next = {
      css: css ?? "",
      cssComplete: true,
      html,
      htmlComplete: Boolean(htmlComplete),
    };
    pendingPreview.current = next;
    const flush = () => {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      const preview = pendingPreview.current;
      if (!preview) return;
      const bodyHtml = processPartialHtml(preview.html);
      if (!bodyHtml.trim()) return;
      lastPreview.current = preview;
      frameRef.current?.contentWindow?.postMessage(
        {
          channel: SANDBOX_BRIDGE_CHANNEL,
          token,
          type: SandboxHostMessageType.PREVIEW_UPDATE,
          bodyHtml,
          inlineStyles: extractCompleteStyles(preview.html),
          css: preview.css,
        },
        "*",
      );
    };
    // 首段可展示 HTML、CSS 闭合和 HTML 闭合立即刷新，其余增量合并到同一个时间窗。
    if (!previous || (!previous.htmlComplete && next.htmlComplete)) {
      flush();
    } else if (
      timerRef.current === undefined &&
      (previous.html !== next.html || previous.css !== next.css)
    ) {
      timerRef.current = setTimeout(flush, THROTTLE_MS);
    }
  }, [css, cssComplete, html, htmlComplete, isReady, isStreaming, token]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const height = clampSandboxHeight(
    reportedHeight ?? getCachedSandboxHeight(cacheKey) ?? initialHeight,
  );
  return (
    <iframe
      aria-hidden={isPending || undefined}
      className={
        isPending
          ? "pointer-events-none absolute inset-x-0 top-0 block w-full border-0 opacity-0"
          : "block w-full border-0"
      }
      inert={isStreaming || isPending}
      ref={frameRef}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{ height }}
      title={title}
    />
  );
}
