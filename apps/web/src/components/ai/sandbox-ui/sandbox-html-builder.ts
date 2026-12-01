// 生成预览与交互 iframe 文档，并定义两端使用的消息协议。
import {
  clampSandboxHeight,
  MAX_SANDBOX_UI_HEIGHT,
  MIN_SANDBOX_UI_HEIGHT,
} from "@pi-harness/agent-runtime/generative-ui";
import { isPlainObject } from "es-toolkit";
import { escapeStyleContent } from "./process-partial-html";

export const SANDBOX_BRIDGE_CHANNEL = "pi-sandbox-v1";

export const SandboxHostMessageType = {
  CALL_RESULT: "call:result",
  FINAL_EXEC: "final:exec",
  THEME_UPDATE: "theme:update",
  PREVIEW_UPDATE: "preview:update",
} as const;

export type SandboxHostMessageType =
  (typeof SandboxHostMessageType)[keyof typeof SandboxHostMessageType];

export const SandboxClientMessageType = {
  CALL: "call",
  ERROR: "error",
  READY: "ready",
  RENDERED: "rendered",
  RESIZE: "resize",
} as const;

export type SandboxClientMessageType =
  (typeof SandboxClientMessageType)[keyof typeof SandboxClientMessageType];

export const SandboxBridgeMethod = {
  COPY_TEXT: "copyText",
  SEND_PROMPT: "sendPrompt",
} as const;

export type SandboxBridgeMethod = (typeof SandboxBridgeMethod)[keyof typeof SandboxBridgeMethod];

export type SandboxClientMessage =
  | { readonly type: typeof SandboxClientMessageType.READY }
  | {
      readonly height: number;
      readonly type:
        | typeof SandboxClientMessageType.RENDERED
        | typeof SandboxClientMessageType.RESIZE;
    }
  | {
      readonly fatal: boolean;
      readonly message: string;
      readonly type: typeof SandboxClientMessageType.ERROR;
    }
  | {
      readonly arg: string;
      readonly method: SandboxBridgeMethod;
      readonly requestId: string;
      readonly type: typeof SandboxClientMessageType.CALL;
    };

export interface SandboxThemeTokens {
  readonly accent: string;
  readonly background: string;
  readonly border: string;
  readonly colorScheme: "dark" | "light";
  readonly foreground: string;
  readonly muted: string;
  readonly surface: string;
}

const DEFAULT_LIGHT_THEME_TOKENS: SandboxThemeTokens = {
  accent: "#2563eb",
  background: "transparent",
  border: "rgba(15, 23, 42, 0.12)",
  colorScheme: "light",
  foreground: "#111827",
  muted: "#6b7280",
  surface: "#ffffff",
};

// 对最终文档开放工具契约中的常用 CDN，网络请求与子框架仍由 default-src 禁止。
const SANDBOX_CDNS =
  "https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://d3js.org https://code.jquery.com";

/** 为预览和最终文档设置资源白名单。 */
function buildSandboxCsp(nonce: string, isFinal: boolean): string {
  const cdns = isFinal ? ` ${SANDBOX_CDNS}` : "";
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'${cdns}`,
    `style-src 'unsafe-inline'${cdns}`,
    `img-src data: blob:${cdns}`,
    `font-src data:${cdns}`,
    "media-src data: blob:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/**
 * 每个沙箱实例的独立通信令牌，同时作为预览 CSP nonce，仅包含 nonce 合法字符。
 */
export function createSandboxToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 将数据序列化到内联脚本，避免结束标签截断脚本。 */
function serializeScriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

/** 读取当前应用主题的语义色。 */
export function readHostSandboxThemeTokens(): SandboxThemeTokens {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return DEFAULT_LIGHT_THEME_TOKENS;
  }
  const root = document.documentElement;
  const styles = window.getComputedStyle(root);
  const readVar = (name: string, fallback: string): string => {
    const value = styles.getPropertyValue(name).trim();
    return value || fallback;
  };
  const colorScheme =
    root.classList.contains("dark") ||
    root.dataset.theme === "dark" ||
    styles.colorScheme.includes("dark")
      ? "dark"
      : "light";

  return {
    accent: readVar("--accent", DEFAULT_LIGHT_THEME_TOKENS.accent),
    background: "transparent",
    border: readVar("--border", DEFAULT_LIGHT_THEME_TOKENS.border),
    colorScheme,
    foreground: readVar("--foreground", colorScheme === "dark" ? "#f3f4f6" : "#111827"),
    muted: readVar("--muted", colorScheme === "dark" ? "#9ca3af" : "#6b7280"),
    surface: readVar("--surface", colorScheme === "dark" ? "#18181b" : "#ffffff"),
  };
}

/** 生成可在 iframe 内独立使用的宿主主题样式。 */
export function buildSandboxThemeCss(theme: SandboxThemeTokens): string {
  const css = [
    `:root {`,
    `  color-scheme: ${theme.colorScheme};`,
    `  --pi-bg: ${theme.background};`,
    `  --pi-surface: ${theme.surface};`,
    `  --pi-fg: ${theme.foreground};`,
    `  --pi-muted: ${theme.muted};`,
    `  --pi-border: ${theme.border};`,
    `  --pi-accent: ${theme.accent};`,
    `}`,
    `*, *::before, *::after { box-sizing: border-box; }`,
    `html, body {`,
    `  margin: 0;`,
    `  padding: 0;`,
    `  background: transparent;`,
    `  color: var(--pi-fg);`,
    `  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;`,
    `  -webkit-font-smoothing: antialiased;`,
    `}`,
  ].join("\n");
  return css;
}

/** 两种文档共用主题热更新和按帧测量逻辑。 */
function buildSharedBridgeScript(): string {
  return `
  var measureFrame = 0;
  var lastHeight;
  function postToHost(payload) {
    window.parent.postMessage(Object.assign(payload, { channel: CHANNEL, token: TOKEN }), "*");
  }
  // 测量正文而非根元素，让内容缩短时也能缩小外层卡片。
  function measureHeight() {
    var body = document.body;
    var style = getComputedStyle(body);
    var height = Math.ceil(body.scrollHeight + (parseFloat(style.marginTop) || 0)
      + (parseFloat(style.marginBottom) || 0));
    return Math.min(${MAX_SANDBOX_UI_HEIGHT}, Math.max(${MIN_SANDBOX_UI_HEIGHT}, height));
  }
  function scheduleMeasure() {
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(function () {
      measureFrame = 0;
      var height = measureHeight();
      if (height === lastHeight) return;
      lastHeight = height;
      postToHost({ type: "resize", height: height });
    });
  }
  function observeHeight() {
    var observer = new ResizeObserver(scheduleMeasure);
    observer.observe(document.body);
    window.addEventListener("resize", scheduleMeasure);
    document.addEventListener("load", scheduleMeasure, true);
    scheduleMeasure();
  }
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.channel !== CHANNEL
        || data.token !== TOKEN || data.type !== "theme:update" || typeof data.css !== "string") return;
    document.querySelector("style[data-pi-base]").textContent = data.css;
    scheduleMeasure();
  });
  // 本文档内的锚点可以滚动，其他链接留在沙箱内并取消导航。
  document.addEventListener("click", function (event) {
    var link = event.target.closest?.("a[href], area[href]");
    if (link && !link.getAttribute("href").startsWith("#")) event.preventDefault();
  }, true);
  `;
}

/** 注入首屏主题，后续主题变化通过桥接原位更新。 */
function buildBaseStyleTag(theme: SandboxThemeTokens): string {
  return `<style data-pi-base>${escapeStyleContent(buildSandboxThemeCss(theme))}</style>`;
}

/**
 * 构建流式预览阶段的无脚本沙箱文档。
 * 仅包含最小受信任桥接脚本，接收宿主 `preview:update` 消息后就地更新样式与 body DOM，
 * 避免流式增量更新时反复重载 iframe 造成白屏闪烁。
 */
export function buildPreviewSandboxSrcDoc({
  themeTokens,
  token,
}: {
  readonly themeTokens: SandboxThemeTokens;
  readonly token: string;
}): string {
  const channelLiteral = serializeScriptLiteral(SANDBOX_BRIDGE_CHANNEL);
  const tokenLiteral = serializeScriptLiteral(token);
  const updateTypeLiteral = serializeScriptLiteral(SandboxHostMessageType.PREVIEW_UPDATE);
  const readyTypeLiteral = serializeScriptLiteral(SandboxClientMessageType.READY);

  const previewBootstrap = `(function () {
  var CHANNEL = ${channelLiteral};
  var TOKEN = ${tokenLiteral};
  var UPDATE_TYPE = ${updateTypeLiteral};
  var READY_TYPE = ${readyTypeLiteral};
  ${buildSharedBridgeScript()}

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.token !== TOKEN || data.type !== UPDATE_TYPE) return;

    var oldStyles = document.head.querySelectorAll("[data-pi-preview-style='true']");
    for (var i = 0; i < oldStyles.length; i++) {
      oldStyles[i].remove();
    }
    if (typeof data.css === "string" && data.css.length > 0) {
      var styleEl = document.createElement("style");
      styleEl.setAttribute("data-pi-preview-style", "true");
      styleEl.textContent = data.css;
      document.head.appendChild(styleEl);
    }
    if (typeof data.inlineStyles === "string" && data.inlineStyles.length > 0) {
      var tpl = document.createElement("template");
      tpl.innerHTML = data.inlineStyles;
      var nodes = tpl.content.querySelectorAll("style");
      for (var j = 0; j < nodes.length; j++) {
        nodes[j].setAttribute("data-pi-preview-style", "true");
        document.head.appendChild(nodes[j]);
      }
    }
    if (typeof data.bodyHtml === "string" && document.body) {
      // template 内容是惰性文档：解析期间不会执行脚本或触发 onerror/onload。
      // 预览阶段剥离脚本、嵌入对象与内联事件，保证半截代码绝不提前执行。
      var bodyTpl = document.createElement("template");
      bodyTpl.innerHTML = data.bodyHtml;
      var blocked = bodyTpl.content.querySelectorAll("script, iframe, object, embed, frame, frameset, meta, base, link");
      for (var b = 0; b < blocked.length; b++) {
        blocked[b].remove();
      }
      var all = bodyTpl.content.querySelectorAll("*");
      for (var k = 0; k < all.length; k++) {
        var attrs = all[k].attributes;
        for (var a = attrs.length - 1; a >= 0; a--) {
          var attrName = attrs[a].name.toLowerCase();
          var attrValue = String(attrs[a].value).replace(/\\s+/g, "").toLowerCase();
          if (attrName.indexOf("on") === 0 || attrValue.indexOf("javascript:") === 0) {
            all[k].removeAttribute(attrs[a].name);
          }
        }
      }
      document.body.replaceChildren(bodyTpl.content);
      scheduleMeasure();
    }
  });

  function notifyReady() {
    observeHeight();
    postToHost({ type: READY_TYPE });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", notifyReady, { once: true });
  } else {
    notifyReady();
  }
})();`;

  return [
    "<!doctype html>",
    // 根节点行内样式不会随流式更新被替换，正文高度由外层卡片负责。
    '<html style="overflow: hidden !important">',
    "<head>",
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${buildSandboxCsp(token, false)}" />`,
    buildBaseStyleTag(themeTokens),
    `<script data-pi-bridge="true" nonce="${token}">${previewBootstrap}</script>`,
    "</head>",
    '<body style="overflow: hidden !important"></body>',
    "</html>",
  ].join("\n");
}

/** 安装最终文档的交互桥接与脚本错误上报。 */
function buildFinalBridgeScript(token: string): string {
  const script = `(function () {
  var CHANNEL = ${serializeScriptLiteral(SANDBOX_BRIDGE_CHANNEL)};
  var TOKEN = ${serializeScriptLiteral(token)};
  var pendingCalls = Object.create(null);
  var callSeq = 0;
  var hasExecuted = false;
  var initializationFailed = false;
  var initializationTasks = null;
  ${buildSharedBridgeScript()}

  function formatError(err) {
    if (!err) return "沙箱脚本执行异常";
    if (typeof err === "string") return err;
    if (typeof err.message === "string" && err.message) return err.message;
    try {
      return String(err);
    } catch (_e) {
      return "沙箱脚本执行异常";
    }
  }

  // 同步异常与异步初始化拒绝使用同一条上报路径；fatal 区分是否阻断最终态切换。
  function reportError(error, fatal) {
    var isFatal = fatal !== false;
    if (isFatal) initializationFailed = true;
    postToHost({ type: "error", message: formatError(error), fatal: isFatal });
  }

  function invokeHost(method, arg) {
    return new Promise(function (resolve, reject) {
      if (!navigator.userActivation.isActive) {
        reject(new Error("请在沙箱内操作后再调用宿主功能"));
        return;
      }
      var requestId = "req-" + (++callSeq);
      var timer = setTimeout(function () {
        delete pendingCalls[requestId];
        reject(new Error("宿主调用超时"));
      }, 30000);
      pendingCalls[requestId] = {
        resolve: function () {
          clearTimeout(timer);
          resolve();
        },
        reject: function (message) {
          clearTimeout(timer);
          reject(new Error(message || "宿主调用失败"));
        }
      };
      postToHost({
        type: "call",
        requestId: requestId,
        method: method,
        arg: typeof arg === "string" ? arg : String(arg == null ? "" : arg)
      });
    });
  }

  Object.defineProperty(window, "piSandbox", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: Object.freeze({
      sendPrompt: function (prompt) {
        return invokeHost("sendPrompt", prompt);
      },
      sendFollowUp: function (prompt) {
        return invokeHost("sendPrompt", prompt);
      },
      copyText: function (text) {
        return invokeHost("copyText", text);
      },
      // 生成脚本在初始化时登记必须完成的异步工作，后续交互独立执行。
      waitUntil: function (task) {
        if (!initializationTasks) throw new Error("请在初始化脚本中调用 piSandbox.waitUntil");
        initializationTasks.push(Promise.resolve(task));
      }
    })
  });

  window.addEventListener("error", function (event) {
    // 捕获阶段同时监听外链 CDN <script> / <link> 加载失败，避免静默无提示。
    if (event.target && event.target !== window) {
      var tag = event.target.tagName;
      if (tag === "SCRIPT" || tag === "LINK") {
        var resourceUrl = event.target.src || event.target.href || "外链资源";
        reportError("外部资源加载失败: " + resourceUrl, false);
      }
      return;
    }
    reportError(event.error || event.message, true);
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    reportError(event.reason, true);
  });

  document.addEventListener("securitypolicyviolation", function (event) {
    var directive = event.effectiveDirective || event.violatedDirective || "";
    if (directive.indexOf("script-src") === 0 || directive.indexOf("connect-src") === 0) {
      var blocked = event.blockedURI || "inline";
      reportError("安全策略拦截 (" + directive + "): " + blocked, false);
    }
  });

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.token !== TOKEN) return;

    if (data.type === "call:result") {
      var entry = pendingCalls[data.requestId];
      if (!entry) return;
      delete pendingCalls[data.requestId];
      if (data.ok) {
        entry.resolve();
      } else {
        entry.reject(data.error);
      }
      return;
    }

    if (data.type === "final:exec" && !hasExecuted && Array.isArray(data.scripts)) {
      hasExecuted = true;
      initializationTasks = [];
      // 使用 nonce 脚本执行，让 CSP 保持禁止 eval 和文档内联事件。
      for (var code of data.scripts) {
        var script = document.createElement("script");
        script.nonce = TOKEN;
        script.textContent = code;
        document.head.appendChild(script);
        script.remove();
      }
      var tasks = initializationTasks;
      initializationTasks = null;
      // 等待必要的异步初始化，再在浏览器渲染帧中测量并通知宿主切换。
      Promise.all(tasks).then(function () {
        requestAnimationFrame(function () {
          if (initializationFailed) return;
          var height = measureHeight();
          lastHeight = height;
          postToHost({ type: "rendered", height: height });
        });
      }, reportError);
    }
  });

  var readySent = false;
  var loadFallbackTimer = 0;
  function notifyReady() {
    if (readySent) return;
    readySent = true;
    if (loadFallbackTimer) {
      clearTimeout(loadFallbackTimer);
      loadFallbackTimer = 0;
    }
    postToHost({ type: "ready" });
  }

  function onDomReady() {
    observeHeight();
    if (document.readyState === "complete") {
      notifyReady();
    } else {
      // 等待外链 CDN 脚本与样式完成加载，同时设置 4 秒兜底防止慢图片长期阻塞交互。
      window.addEventListener("load", notifyReady, { once: true });
      loadFallbackTimer = setTimeout(notifyReady, 4000);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
  } else {
    onDomReady();
  }
})();`;

  return `<script data-pi-bridge nonce="${token}">${script}</script>`;
}

/**
 * 构建最终交互沙箱的完整 `srcDoc`。
 * 显式区分整页 HTML 文档与片段：
 * - 片段：补齐标准 `<!doctype html><html><head>...</head><body>...</body></html>`；
 * - 整页：保留原始 `<html>`/`<body>` 属性，在 `<head>` 顶部注入 CSP、基础主题与桥接脚本，并在 `</head>` 前注入用户 CSS。
 */
export function buildFinalSandboxSrcDoc({
  css,
  html,
  themeTokens,
  token,
}: {
  readonly css?: string;
  readonly html: string;
  readonly themeTokens: SandboxThemeTokens;
  readonly token: string;
}): string {
  const headPrefix = [
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${buildSandboxCsp(token, true)}" />`,
    buildBaseStyleTag(themeTokens),
    buildFinalBridgeScript(token),
  ].join("\n");
  const userStyleTag = css
    ? `<style data-pi-user-css="true">${escapeStyleContent(css)}</style>`
    : "";

  const hasFullDocument = /<html[\s>]/i.test(html) || /<head[\s>]/i.test(html);
  if (!hasFullDocument) {
    return [
      "<!doctype html>",
      "<html>",
      "<head>",
      headPrefix,
      userStyleTag,
      "</head>",
      "<body>",
      html,
      "</body>",
      "</html>",
    ]
      .filter(Boolean)
      .join("\n");
  }

  let doc = html;
  if (/<head[\s>]/i.test(doc)) {
    doc = doc.replace(/<head[^>]*>/i, (match) => `${match}\n${headPrefix}\n`);
  } else if (/<html[\s>]/i.test(doc)) {
    doc = doc.replace(/<html[^>]*>/i, (match) => `${match}\n<head>\n${headPrefix}\n</head>\n`);
  } else {
    doc = `<head>\n${headPrefix}\n</head>\n${doc}`;
  }

  if (userStyleTag) {
    if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, () => `\n${userStyleTag}\n</head>`);
    } else {
      doc = `${userStyleTag}\n${doc}`;
    }
  }

  return /^\s*<!doctype/i.test(doc) ? doc : `<!doctype html>\n${doc}`;
}

/**
 * 校验并解析沙箱 iframe 发往宿主的 `postMessage` 载荷。
 */
export function parseSandboxClientMessage(
  data: unknown,
  expectedToken: string,
): SandboxClientMessage | null {
  if (!isPlainObject(data)) return null;
  if (data.channel !== SANDBOX_BRIDGE_CHANNEL || data.token !== expectedToken) return null;

  switch (data.type) {
    case SandboxClientMessageType.READY:
      return { type: SandboxClientMessageType.READY };
    case SandboxClientMessageType.RENDERED:
    case SandboxClientMessageType.RESIZE:
      if (typeof data.height !== "number" || !Number.isFinite(data.height)) return null;
      return {
        height: clampSandboxHeight(Math.ceil(data.height)),
        type: data.type,
      };
    case SandboxClientMessageType.ERROR:
      if (typeof data.message !== "string") return null;
      return {
        fatal: data.fatal !== false,
        message: data.message.slice(0, 400),
        type: SandboxClientMessageType.ERROR,
      };
    case SandboxClientMessageType.CALL: {
      if (typeof data.requestId !== "string" || !data.requestId) return null;
      if (
        data.method !== SandboxBridgeMethod.SEND_PROMPT &&
        data.method !== SandboxBridgeMethod.COPY_TEXT
      ) {
        return null;
      }
      if (typeof data.arg !== "string") return null;
      return {
        arg: data.arg,
        method: data.method,
        requestId: data.requestId,
        type: SandboxClientMessageType.CALL,
      };
    }
    default:
      return null;
  }
}
