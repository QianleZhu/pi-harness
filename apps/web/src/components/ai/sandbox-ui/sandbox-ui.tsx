"use client";

// 保持流式预览的 iframe 稳定，在最终文档就绪后开启受控交互。
import { Button, Spinner } from "@heroui/react";
import { clampSandboxHeight } from "@pi-harness/agent-runtime/generative-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  extractCompleteStyles,
  processPartialHtml,
} from "./process-partial-html";
import {
  getCachedSandboxHeight,
  setCachedSandboxHeight,
} from "./sandbox-height-cache";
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

interface SandboxUiProps {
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

/** 提供源码展开与重新运行。预览和最终文档各自拥有独立的 iframe 与令牌。 */
export function SandboxUi(props: SandboxUiProps) {
  const { html, isStreaming, stageText } = props;
  const [attempt, setAttempt] = useState(0);
  const [isSourceVisible, setIsSourceVisible] = useState(false);
  const canRender = Boolean(html);
  const isFinal = !isStreaming;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {canRender && (!isFinal || props.htmlComplete) ? (
        <SandboxFrame
          key={`${props.cacheKey}:${isFinal}:${attempt}`}
          {...props}
        />
      ) : (
        <div
          className="flex items-center justify-center gap-2 rounded-xl bg-surface px-3 text-xs text-muted"
          role={isStreaming ? "status" : "alert"}
          style={{ minHeight: Math.min(props.initialHeight, 240) }}
        >
          {isStreaming ? <Spinner size="sm" /> : null}
          {isStreaming
            ? (stageText ?? "等待沙箱内容…")
            : "沙箱参数无效，无法渲染。"}
        </div>
      )}
      {isFinal && canRender ? (
        <>
          <div className="flex flex-wrap justify-end gap-1">
            <Button
              aria-expanded={isSourceVisible}
              onPress={() => setIsSourceVisible(!isSourceVisible)}
              size="sm"
              variant="ghost"
            >
              {isSourceVisible ? "收起源码" : "查看源码"}
            </Button>
            <Button
              onPress={() => setAttempt((value) => value + 1)}
              size="sm"
              variant="ghost"
            >
              重新运行
            </Button>
          </div>
          {isSourceVisible ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-surface p-3 text-xs">
              {[
                props.css && `/* CSS */\n${props.css}`,
                html,
                props.jsFunctions,
                ...(props.jsExpressions ?? []),
              ]
                .filter(Boolean)
                .join("\n\n")}
            </pre>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** 接收高度、运行状态和白名单请求，向当前文档发送预览、主题或最终脚本。 */
function SandboxFrame({
  cacheKey,
  css,
  cssComplete,
  html = "",
  htmlComplete,
  initialHeight,
  isStreaming,
  jsExpressions,
  jsFunctions,
  onSendPrompt,
  title,
}: SandboxUiProps) {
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
  const [error, setError] = useState<string>();
  const promptHandler = useRef(onSendPrompt);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastPreview = useRef<
    | { css: string; cssComplete: boolean; html: string; htmlComplete: boolean }
    | undefined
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
    const readyTimeout = setTimeout(
      () => setError(READY_TIMEOUT_ERROR),
      READY_TIMEOUT_MS,
    );

    // 实例令牌区分重跑，窗口来源与 opaque origin 区分其他 iframe 和宿主。
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== target || event.origin !== "null") return;
      const message = parseSandboxClientMessage(event.data, token);
      if (!message) return;
      switch (message.type) {
        case SandboxClientMessageType.READY:
          clearTimeout(readyTimeout);
          setError((current) =>
            current === READY_TIMEOUT_ERROR ? undefined : current,
          );
          setIsReady(true);
          break;
        case SandboxClientMessageType.RESIZE:
          if (!isStreaming) setCachedSandboxHeight(cacheKey, message.height);
          setReportedHeight(message.height);
          break;
        case SandboxClientMessageType.ERROR:
          setError(message.message || "沙箱脚本执行异常");
          break;
        case SandboxClientMessageType.CALL: {
          if (isStreaming) return;
          // 历史重放会执行初始化脚本，宿主副作用需要当前 iframe 的用户操作。
          const perform = async () => {
            if (
              document.activeElement !== frame ||
              !navigator.userActivation.isActive
            ) {
              throw new Error("请在沙箱内操作后再调用宿主功能");
            }
            if (message.method === SandboxBridgeMethod.COPY_TEXT) {
              await navigator.clipboard.writeText(message.arg);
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
            () => reply(false, "宿主操作失败"),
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
  }, [cacheKey, isStreaming, token]);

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
    if (!isReady || isStreaming) return;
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
    if (!isReady || !isStreaming) return;
    const previous = lastPreview.current;
    const next = {
      css: cssComplete ? (css ?? "") : "",
      cssComplete: !!cssComplete,
      html,
      htmlComplete: !!htmlComplete,
    };
    pendingPreview.current = next;
    const flush = () => {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      const preview = pendingPreview.current;
      if (!preview) return;
      lastPreview.current = preview;
      frameRef.current?.contentWindow?.postMessage(
        {
          channel: SANDBOX_BRIDGE_CHANNEL,
          token,
          type: SandboxHostMessageType.PREVIEW_UPDATE,
          bodyHtml: processPartialHtml(preview.html),
          inlineStyles: extractCompleteStyles(preview.html),
          css: preview.css,
        },
        "*",
      );
    };
    // 首段 HTML、CSS 闭合和 HTML 闭合立即刷新，其余增量合并到同一个时间窗。
    if (
      !previous ||
      (!previous.cssComplete && next.cssComplete) ||
      (!previous.htmlComplete && next.htmlComplete)
    ) {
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
    <div className="flex flex-col gap-2">
      <div className="relative overflow-hidden rounded-xl bg-surface">
        <iframe
          className="block w-full border-0"
          inert={isStreaming}
          ref={frameRef}
          referrerPolicy="no-referrer"
          //允许执行脚本
          sandbox="allow-scripts"
          //完整html字符串
          srcDoc={srcDoc}
          style={{ height }}
          title={title}
        />
        {!isReady && !error ? (
          <div
            className="absolute inset-0 flex items-center justify-center gap-2 bg-surface text-xs text-muted"
            role="status"
          >
            <Spinner size="sm" />
            正在加载沙箱…
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="break-words text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
