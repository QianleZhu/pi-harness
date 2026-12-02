# PI Harness 如何在聊天里渲染生成式 UI

一张带表单的行程卡片，可以让用户修改目的地，再点按钮把当前选择发给模型。一个带画布的模拟器，则需要模型生成自己的 HTML、CSS 和 JavaScript。这两种内容在 PI Harness 里都占助手消息中的一个位置，都由工具参数描述，Web 收到参数后分别渲染。

简单界面优先交给 `render_ui`。它让模型用项目已有的 HeroUI 组件搭页面，适合指标卡、表格、基础图表、筛选和表单。需要 Canvas、SVG、WebGL 或复杂自定义交互时，再由 `render_sandbox_ui` 创建浏览器沙箱。助手 Markdown 的图表、公式和流程图仍走原来的 Markdown 渲染器。模型的选择规则写在 System Prompt 里，具体字段和生成要求放在各自的工具描述里。

## 一段工具参数怎样变成消息卡片

两个工具都注册为内置只读工具。工具在 daemon 侧接收参数、验证和规范化，返回摘要与结构化详情。卡片是否画出来、浏览器脚本有没有运行，则由 Web 负责。浏览器安全的 `@pi-harness/agent-runtime/generative-ui` 入口把同一套参数类型和解析器提供给 Web。

生成过程中，Runtime 把 PI 的 `toolcall_delta` 转成 `message.delta`，通过 SSE 发给前端。会话投影按 Run 和消息内容槽累积 `argsText`，再按工具名选解析器。`toolCallId` 用来构造稳定的卡片 ID，所以同一次调用可以在同一个位置由部分参数更新到完整参数。这里拿到的是越来越长的 JSON 字符串，Web 先试完整 JSON，生成中再用 `partial-json` 读出当前能用的字段。

收到 `message.completed` 后，Web 从完整助手消息里的工具调用重新解析参数，覆盖流式投影。打开历史会话也走这条完成态路径。工具参数随完整消息进 Session JSONL，流式增量留在实时链路，表单值、画布状态和 iframe 都在浏览器端随组件生命周期存在。

```text
模型工具参数增量
  → Runtime 的 message.delta
  → SSE
  → Web 累积 argsText 并投影成卡片
  → render_ui 组件树 / render_sandbox_ui 预览
  → message.completed 提供完整参数
  → 更新同一张卡片或从会话历史重建
```

[工具契约与校验](../packages/tools/src/tools/generative-ui.ts) · [事件转换](../packages/agent-runtime/src/event-adapter.ts) · [会话投影](../apps/web/src/features/chat/utils/session-messages.ts) · [流式参数解析](../apps/web/src/features/chat/utils/streaming-generative-ui.ts)

## 预置组件的交互从 fieldKey 开始

`render_ui` 接收一棵以 `root` 为根的组件树，还可以带标题、描述和 `initialState`。模型选择节点类型和属性，Web 的 `GenerativeUiNodeRenderer` 递归把节点映射到 React 组件。布局节点包括 `stack`、`grid`、`card`、`tabs` 和 `divider`。展示类支持文本、徽标、指标、列表、表格，图表用 HeroUI Pro 兼容包提供的柱状、折线、面积和饼图。输入框、选择器、开关和按钮负责交互。

工具用扁平的 TypeBox Schema 接收参数，具体节点由共享解析器递归校验。根节点的深度从 0 开始，深度上限是 8，节点预算是 120。daemon 侧执行 `render_ui` 时走严格诊断解析 `parseRenderUiDataWithDiagnostics`，无论根节点还是子节点出现不支持的 `type`、缺少必填字段、空列/空数据或超限，都会返回精确到节点路径的错误信息（例如 `root.children[0]: 不支持的节点类型 "metric"`），帮助模型在重试时一次修正。Web 侧渲染流式增量和历史会话快照则使用 `parseRenderUiData`，对未闭合或历史遗留的异常子节点保持宽容，根节点尚未成形先显示进度，渲染异常由卡片内的 Error Boundary 捕获并支持原地重试。

拿对话里讨论过的行程卡片做例子。

```json
{
  "title": "行程规划",
  "initialState": { "city": "广州", "days": 2 },
  "root": {
    "type": "stack",
    "children": [
      { "type": "input", "fieldKey": "city", "label": "目的地" },
      { "type": "text", "content": "当前目的地是 {{city}}" },
      {
        "type": "button",
        "label": "改为深圳",
        "action": { "type": "set_state", "fieldKey": "city", "value": "深圳" }
      },
      {
        "type": "button",
        "label": "生成行程",
        "action": { "type": "send_prompt", "prompt": "帮我规划 {{city}} 的 {{days}} 日游" }
      }
    ]
  }
}
```

`fieldKey` 就是卡片状态对象里的字段名。这里输入框读 `state.city`，改成「珠海」时只向上报 `onStateChange("city", "珠海")`。父组件 `GenerativeUiSurface` 持有整张卡片的状态，子节点通过渲染参数读取它。文字节点在重新渲染时用同一个 `state.city` 替换 `{{city}}`，所以两处一起变化。

这也是 `setState` 要返回整个对象的原因。`useState` 用返回值替换这份状态，展开 `current` 是为了保留 `days` 等其他字段，实际覆盖的只有 `city`。值相同时，直接返回原对象。

```ts
// 记录用户动过的字段并写入 LRU 缓存，后续模型补发初始值或滚动重挂载时都能保留。
dirtyKeysRef.current.add(fieldKey);
if (cacheKey) setCachedGenerativeUiField(cacheKey, fieldKey, value);
setState((current) =>
  current[fieldKey] === value
    ? current
    : { ...current, [fieldKey]: value },
);
```

模型有时会在用户已经能操作界面之后继续补全参数。卡片会重新接收 `initialState`，逐个合并用户还没改过的字段。比如用户先把广州改成珠海，模型随后又传来 `{ city: "深圳", days: 3 }`，合并结果就是 `{ city: "珠海", days: 3 }`。判断依据是用户有没有改过这个字段，改回原值也仍然算编辑过。用户改动过的字段和切换过的 `tabs` 选中项还会按卡片 ID 缓存在内存 LRU 表里（上限 200 条），长对话中卡片滑出虚拟列表卸载后再滑回来，填写过的内容和当前选项卡不会重置。图表组件 `GenerativeUiChart` 则通过 `memo` 和 `useMemo` 隔离数据映射，在同一张卡片的输入框里打字时不会连带重绘 Recharts SVG。

「改为深圳」按钮也调用 `onStateChange`，新值取自模型在按钮动作里声明的 `value`。`copy` 会填好模板并写入剪贴板。`send_prompt` 则拿点击当下的字段值填模板，调用会话提供的 `onSendPrompt`。如果卡片仍在生成中，发送按钮暂不可用。真正发送时，空闲会话启动新 Run，仍在运行的会话追加 Follow-up。表单编辑本身只发生在当前卡片，进入会话记录的是用户最后发出去的那条消息。

[卡片状态与流式合并](../apps/web/src/components/ai/generative-ui/generative-ui-surface.tsx) · [状态 LRU 缓存](../apps/web/src/components/ai/generative-ui/generative-ui-state-cache.ts) · [节点渲染和按钮动作](../apps/web/src/components/ai/generative-ui/generative-ui-node-renderer.tsx) · [图表记忆化](../apps/web/src/components/ai/generative-ui/generative-ui-chart.tsx) · [发送消息的会话回调](../apps/web/src/features/chat/views/chat-page.tsx)

## 沙箱预览里，为什么要用 template

`render_sandbox_ui` 让模型按标题、初始高度、进度文案、CSS、HTML、函数定义、执行表达式的顺序生成参数。顺序能让页面更早带上样式，解析器仍按 JSON 语法判断字段有没有闭合。预览阶段做了严格门控：必须等到 `cssComplete` 为真（CSS 已闭合，或整段完成且确实没有 CSS）且 `processPartialHtml(html)` 清洗出非空正文后，才会挂载预览 iframe 并发送更新，避免模型乱序先输出 `html` 或还在输出 `<head>` 时闪出无样式裸 HTML 或空白预览框。表达式数组里已闭合的字符串也能被提取，真正执行要等完整工具调用。

React 先通过 `<iframe srcDoc={srcDoc}>` 创建一个预览文档。`srcDoc` 对应 HTML 的 `srcdoc` 属性，浏览器会把整份字符串当成 iframe 自己的网页。预览文档的 `<head>` 带主题样式、CSP 和桥接脚本，`<body>` 起初是空的。浏览器读到带匹配 nonce 的桥接 `<script>` 就执行它。脚本注册消息监听器，DOM 就绪后用 `postMessage` 回报 `ready`。初始 `srcDoc` 的结构可以缩成下面这样。

```html
<!doctype html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'nonce-demo123'; style-src 'unsafe-inline'">
  <style data-pi-base>body { margin: 0; }</style>
  <script nonce="demo123">/* 注册监听，DOM 就绪时发送 ready */</script>
</head>
<body></body>
</html>
```

宿主收到 `ready` 后，发 `preview:update`，带上三份数据。

| 字段 | iframe 中的去处 |
| --- | --- |
| `css` | 已闭合的独立 CSS 字段，写到 `<head>` 里的 `<style>` |
| `inlineStyles` | 从 HTML 提取的完整样式块，也加到 `<head>` |
| `bodyHtml` | 清理截断标签、实体和头部片段后得到的正文，先进入 `<template>` |

`<template>` 负责暂存浏览器解析出来的 DOM 节点。假设生成的是 `<button onclick="run()">提交</button>`，赋值给 `template.innerHTML` 后，按钮已经在 `template.content` 中，可以查询和修改，画面上还没有它。桥接代码先移除脚本、嵌入标签和 `onclick` 这类内联事件，再把处理后的节点放进可见的 `<body>`。用户先看到按钮的外观，交互等最终页面初始化。清理截断文本发生在宿主侧，清理 DOM 属性发生在 iframe 内部。

```js
// 简化示意。源码会先清除上一批预览样式，并检查消息和节点。
const style = document.createElement("style");
style.textContent = data.css;
document.head.appendChild(style);

const template = document.createElement("template");
template.innerHTML = data.bodyHtml;
template.content.querySelector("button")?.removeAttribute("onclick");
document.body.replaceChildren(template.content);
```

满足预览门控后的首段可展示 HTML 和 HTML 闭合时立即更新，其余变化放进 250 ms 窗口合并。每次换掉的是样式和正文节点，浏览器继续用同一个预览 iframe 绘制。预览阶段的 CSP 没有 CDN 来源，桥接还会过滤 `<script>` 和 `<link>`。如果样式依赖外部 Bootstrap CSS，预览可能先出现一个普通按钮，最终页面加载样式表后才出现对应外观。这也是工具把独立 CSS 放在 HTML 前面生成的理由之一。

[流式 HTML 清理](../apps/web/src/components/ai/sandbox-ui/process-partial-html.ts) · [预览文档与桥接脚本](../apps/web/src/components/ai/sandbox-ui/sandbox-html-builder.ts) · [宿主的增量发送](../apps/web/src/components/ai/sandbox-ui/sandbox-ui.tsx)

## 完整 HTML 已经画出来，JS 怎样让它开始交互

完整工具调用到达后，Web 创建一个新的 iframe，由 `buildFinalSandboxSrcDoc` 组装完整 `srcDoc`。组装器会显式区分整页 HTML 文档和正文片段：片段补齐标准的 `<html><head>...</head><body>...</body></html>`；整页文档保留模型声明的 `<html>`/`<body>` 属性，在 `<head>` 顶部注入 CSP、基础主题和桥接脚本，并在 `</head>` 前通过函数回调替换注入独立 CSS（避免 CSS 中包含 `$$`/`$&` 时被字符串替换误转义）。`<template>` 只用于前一阶段的预览，白名单 CDN 资源在这个阶段由浏览器按文档里的声明加载。

最终桥接在 `DOMContentLoaded` 即刻开启高度监听，而 `ready` 会等到 `window.load`（配合 4 秒兜底超时防单个慢外链资源长期阻塞）才发送，确保外链样式表和 CDN 脚本就绪后再执行初始化和首帧测高。宿主接到 `ready` 后发 `final:exec`，把 `jsFunctions` 放在前面，各条 `jsExpressions` 依序放在后面。`SandboxUi` 通过 `memo` 减少无效重渲染，`SandboxFrame` 也用 `hasSentExecRef` 守卫（与 iframe 内的 `hasExecuted` 双保险），确保同一实例只派发一次脚本。

`postMessage` 里传的是代码字符串。桥接脚本新建一个 `<script>`，设好 `nonce` 和 `textContent`，再把它插进 iframe 自己的 `<head>`。插入文档时，浏览器检查 CSP 并执行脚本。脚本内部的 `document.querySelector` 查的是 iframe 已经解析好的页面，可以直接绑定按钮或更新画布。执行后移除临时 `<script>`，已完成的 DOM 修改和事件绑定继续生效。

```js
const script = document.createElement("script");
script.nonce = TOKEN;
script.textContent = code;
document.head.appendChild(script);
script.remove();
```

每次挂载生成一个随机值。浏览器把它当 CSP 的 nonce 来匹配内联脚本。项目代码把同一个值当 `token`，显式写进消息并在接收端比较。比如计数器的令牌是 `abc123`，它报告高度时会手动带上这个值。宿主先用 `event.source` 核对发送窗口，再检查不透明源、频道、令牌和消息字段。iframe 接收更新时则核对发送者是不是父窗口。重新挂载或重跑生成新令牌，旧消息无法通过这次实例的校验。

iframe 使用 `sandbox="allow-scripts"`，文档的 CSP 默认拒绝资源。最终态允许配置好的 HTTPS CDN 来源加载脚本、样式、图片和字体，列表包含 jsDelivr、unpkg、cdnjs、d3js.org 和 code.jquery.com。它依然没有同源权限。CSP 的 `default-src 'none'` 也会拦住普通 `fetch` 等连接请求。对话中讨论的「宿主」指外层 React 页面，iframe 消息在浏览器内往返。

生成代码需要和会话交互时，可以调用 `window.piSandbox.sendPrompt` 或其别名 `sendFollowUp`，也可以用 `copyText` 请求剪贴板。桥接为每次调用分配 `requestId`，先在 iframe 内核对 `navigator.userActivation.isActive`，宿主再检查 iframe 已完成初始化、来源与令牌匹配且焦点落在该 iframe 上（不在父窗口重复校验跨帧异步容易过期的 `userActivation`），通过后走现有的会话或剪贴板逻辑。`copyText` 成功后宿主统一弹出轻提示，失败时则把具体错误原因回传给 iframe 里的 Promise，不再吞成泛化文案。单纯给按钮加一或在画布上拖动，生成代码可以自己改自己的页面。

[最终脚本执行与桥接协议](../apps/web/src/components/ai/sandbox-ui/sandbox-html-builder.ts) · [宿主的消息校验和操作回调](../apps/web/src/components/ai/sandbox-ui/sandbox-ui.tsx)

## 滚动条、加载遮罩和交接闪烁

对照本地 CopilotKit 的 `OpenGenerativeUIActivityRenderer` 时，能看到它把滚动限制注入 iframe 自己的文档，并在生成期间用外层半透明遮罩挡住点击。它切换到最终端时先销毁预览，随后创建新 iframe。这段顺序会在新文档还没准备好时留下一个可见空档。PI Harness 的交接改成让两个 iframe 在短时间内都挂着，外层仍显示原来的预览。

滚动条问题要在 iframe 内部处理。聊天卡片的 `overflow-hidden` 只影响卡片自己的裁剪，iframe 内部页面有自己的滚动范围。现在预览根节点和正文使用固定的 `overflow: hidden !important`，后续替换生成样式时保留这条规则。内容变高时继续上报高度，由外层撑开卡片。最终页面仍能滚动，所以超过高度上限的内容依然可看。

半透明遮罩留在稳定的外层容器，流式期间能看到下方的页面越来越完整。收到完整工具参数后，最终 iframe 先在隐藏层挂载，旧预览和它的高度继续占着原来的位置。这里要等两个时点。`ready` 只说明 DOM 能接收脚本，`rendered` 才表示初始化已跑完并测到了高度。宿主收到 `rendered`，再在同一次更新里显示新 iframe、撤掉遮罩、卸载预览。

有些界面要等异步工作才能用，例如异步加载白名单上的组件库之后，才给按钮绑定事件。工具提示让生成代码在初始化表达式里同步登记这份 Promise。

```js
window.piSandbox.waitUntil(initialize());
```

桥接执行完所有同步脚本，等待登记的 Promise，再在渲染帧里测量并回报。普通点击和持续动画独立运行。生成脚本若依赖 `async` CDN 脚本或其他异步工作，需要通过登记的 Promise 明确表达这个依赖。

错误上报按 `fatal` 区分两类：运行期同步异常、未处理的 Promise 拒绝和初始化任务失败属于阻断型错误，会立即终止加载态并允许用户重新运行，已有预览留在原位；捕获阶段的外链 `<script>`/`<link>` 加载失败以及 `securitypolicyviolation`（针对 `script-src` 与 `connect-src`）属于非阻断诊断提示，会直接把被拦截或加载失败的具体信息展示在卡片下方，不会误卸载已经正常渲染出来的界面。最终卡片的「查看源码」「重新运行」按钮收在卡片头部右侧，流式阶段同位置展示进度提示；展开源码复用 `AssistantCodeBlock`，按 HTML / CSS / JavaScript 分 Tab 提供高亮和一键复制（面板内容独立渲染在 `<Tabs>` 之外）。

[交接与遮罩状态](../apps/web/src/components/ai/sandbox-ui/sandbox-ui.tsx) · [初始化完成回执](../apps/web/src/components/ai/sandbox-ui/sandbox-html-builder.ts)

## 高度、主题和历史卡片

两种沙箱文档共用高度测量。`ResizeObserver` 观察 `body`，测量请求按帧合并，通过 `resize` 报给 React。iframe 在测量前用 `initialHeight` 作为起始高度，缺省值是 320 px，实测高度限制在 120 到 1200 px。首次流式无预览时，外层加载占位最多预留 240 px；历史重挂载或重跑若命中缓存高度，则直接按上次实测高度撑住外层容器，避免等待 `rendered` 期间先塌缩再弹回。最终高度缓存在内存里，虚拟列表回看历史时也复用它做估算。预置组件卡片则按组件树估算高度，两者挂载后都交给 `measureElement` 测量实际行高。

对话历史的 `overscan` 是 8，表示可见范围上下各缓冲最多 8 个列表项。当前轮末尾带加载消息时，活动轮次单独走尾部渲染。同一次挂载内的双 iframe 交接会留住旧画面。沙箱卡片移出虚拟窗口再挂载时，用完整参数重新初始化，内存里缓存的是上次测得的高度，iframe 里的运行态随组件生命周期存在；预置组件卡片则会从独立的 LRU 状态缓存恢复用户填过的字段和选中的选项卡。

主题先作为基础 CSS 注入 iframe。宿主切换亮暗模式时，再用 `theme:update` 更新 `--pi-surface`、`--pi-fg`、`--pi-muted` 等变量，无需重建页面。两个工具也共用一段视觉提示，要求按 4 px 和 8 px 的节奏组织间距，使用语义色与清楚的操作层级，给键盘操作保留可见反馈。预置组件复用 HeroUI 自身的视觉状态。沙箱用注入的主题变量写 CSS，窄宽度下自然换行，尽量少叠加卡片、边框、阴影和装饰。

[虚拟列表与尺寸估算](../apps/web/src/features/chat/components/thread-message-list.tsx) · [沙箱高度缓存](../apps/web/src/components/ai/sandbox-ui/sandbox-height-cache.ts) · [预置组件状态缓存](../apps/web/src/components/ai/generative-ui/generative-ui-state-cache.ts) · [工具的视觉提示](../packages/tools/src/prompts/generative-ui.ts)

## 验证记录

浏览器测试用构造的会话事件和工具参数走了一遍预览到最终页面的路径。它检查了增量渲染是否复用 iframe、预览滚动限制是否生效、遮罩是否半透明。最终脚本故意挂起一项初始化 Promise，测试会在 `ready` 已到的情况下确认旧画面和遮罩还在，再放行初始化，检查新页面能点击、遮罩消失、旧 iframe 卸载。同步异常、异步拒绝、无 JS 页面、重新运行、主题更新和高度上限也有覆盖。

后续一轮优化补充了自动化验证脚本，覆盖预览门控与 `processPartialHtml`、整页与片段的 `srcDoc` 组装及 CSS 中 `$` 字符防转义、`window.load` 兜底与 `securitypolicyviolation`/资源失败监听、`fatal` 错误区分、预置组件 LRU 状态缓存淘汰，以及 `render_ui` 精准路径诊断报错。`tools`、`agent-runtime`、`web` 三个包的 TypeScript 类型检查和全部改动文件的 Biome 检查均通过。

这些测试验证了渲染、交接、缓存和校验行为，使用的生成参数来自测试用例，剪贴板走测试替身。真实模型生成页面的视觉一致性还需要通过实际会话观察。

