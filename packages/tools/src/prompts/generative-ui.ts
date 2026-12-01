// 两种生成式 UI 共享 PI Harness 的视觉约定。
const GENERATIVE_UI_STYLE_GUIDANCE = [
  "视觉风格沿用 PI Harness 的 HeroUI 设计：浅色和深色都要清晰，以中性的语义色表面为主，强调色只用于主操作、选中项或关键数据，状态色只用于有实际含义的反馈。",
  "按 4px/8px 节奏组织间距。保持同级元素对齐、同类卡片一致，标题简短，次要说明用弱化文字，数字尽量使用等宽数字。减少重复标题、装饰标签、嵌套卡片、额外边框和叠加阴影。",
  "内容按可用宽度排布，窄屏上将多列收为单列或自然换行。每组只突出一个主操作，次要操作用较弱样式；提供清楚的表单标签和键盘可见反馈，焦点用背景或文字变化表达。",
].join("\n");

export const RENDER_UI_TOOL_DESCRIPTION = [
  "【首选交互 UI 工具】在对话时间线中渲染由预置 HeroUI 基础组件自由拼装而成的可交互界面。",
  "需要展示交互式 UI 时，必须先评估本工具能否满足需求；只要预置组件拼装能够表达，优先使用本工具，不要改用 render_sandbox_ui。",
  "适用于绝大多数结构化展示与轻交互场景：指标卡片、对比看板、数据表格、基础图表（柱状/折线/面积/饼图）、选项卡、表单筛选、参数配置，以及带按钮触发下一轮对话的引导界面。",
  "组件树由 root 节点递归构成，支持的节点 type：",
  "- 布局容器：stack（direction: vertical|horizontal, gap, align, wrap, children）、grid（columns: 1-4, gap, children）、card（title, description, children, footer）、tabs（defaultTab, tabs: [{id, label, children}]）、divider。",
  "- 内容展示：text（content, variant: heading|subheading|body|muted|markdown）、badge（label, color: default|accent|success|warning|danger）、stat（label, value, description, trend: up|down|neutral, change）、list（items: [{title, description?, badge?}]）、table（columns: [{key, label}], rows: Record<string, string|number|boolean>[]）、chart（chartType: bar|line|area|pie, title?, data: [{label, value}]）。",
  "- 交互控件：input（fieldKey, label?, placeholder?, inputType?: text|number|textarea）、select（fieldKey, label?, placeholder?, options: [{value, label}]）、switch（fieldKey, label?, description?）、button（label, variant?: primary|secondary|tertiary|ghost|danger, action）。",
  "- 按钮 action 支持：send_prompt（点击后作为新用户消息触发下一轮对话，prompt 中可用 {{fieldKey}} 引用当前表单/开关状态）、set_state（更新本地 state[fieldKey]=value 实现纯前端交互）、copy（复制文本）。",
  GENERATIVE_UI_STYLE_GUIDANCE,
  "用 stack 和 grid 布局，用卡片分隔真正独立的内容；有外层 title/description 时，省去内容区重复标题。主按钮用 primary，次要动作用 secondary/ghost；使用预置组件自带的样式与交互状态。",
  "所有文本保持简洁清晰，不要在标题中使用 emoji；可通过 initialState 预设交互控件初始值。",
].join("\n");

export const RENDER_SANDBOX_UI_TOOL_DESCRIPTION = [
  "【仅在预置组件无法满足时使用】在隔离的沙箱 iframe 中渲染自定义 HTML + CSS + JavaScript 交互式界面。",
  "调用前必须先评估 render_ui 能否满足需求：对于常规看板、指标卡、数据表格、基础图表（柱状/折线/面积/饼图）、选项卡、筛选表单、参数配置或点击按钮触发下一轮对话，一律使用 render_ui 而非本工具。",
  "仅当预置组件确实无法满足时才使用本工具：自定义 Canvas/WebGL/SVG 动画、实时复杂公式计算器、交互式物理/业务模拟器、自定义画板/拖拽交互，或需要 D3、Three.js、ECharts、Chart.js 等外部 CDN 可视化库的场景。",
  "安全边界：代码运行在无同源权限的沙箱 iframe（仅允许脚本，禁止 allow-same-origin），禁止使用 localStorage、sessionStorage、document.cookie、IndexedDB 或访问宿主机同源 API。",
  "最终文档允许通过 <script> 或 <link> 加载白名单 CDN：cdn.jsdelivr.net、unpkg.com、cdnjs.cloudflare.com、d3js.org、code.jquery.com。禁止 fetch 等网络请求及内联事件，脚本逻辑放入 jsFunctions/jsExpressions。",
  "在沙箱内处理真实点击或键盘操作时，可调用全局异步桥接对象 window.piSandbox：",
  "- window.piSandbox.sendPrompt(prompt: string): Promise<void>（向当前会话发送新消息触发下一轮对话）",
  "- window.piSandbox.copyText(text: string): Promise<void>（复制文本到剪贴板）",
  GENERATIVE_UI_STYLE_GUIDANCE,
  "CSS 优先复用 iframe 提供的 --pi-bg、--pi-surface、--pi-fg、--pi-muted、--pi-border、--pi-accent，沿用宿主字体与亮暗主题。在消息卡片宽度内排版，避免固定整页宽高、重复背景层、粗边框、强渐变、焦点光环和装饰性动效。",
  "参数生成顺序极其关键，必须严格按以下顺序输出字段以支持流式渐进预览：",
  "1. title（简短标题）",
  "2. initialHeight（预估初始高度，单位 px，范围 120-1200）",
  "3. placeholderMessages（生成期间展示的 1-4 条简短进度文案）",
  "4. css（所有样式优先输出，CSS 完整后用户即可看到流式预览）",
  "5. html（页面结构，用于流式构建预览）",
  "6. jsFunctions（可复用的函数定义）",
  "7. jsExpressions（按顺序逐条执行的初始化与交互绑定表达式）",
  "初始化与重放契约：jsFunctions 和 jsExpressions 在最终 HTML DOM 就绪后执行，且在历史会话重新打开时也会重放。请直接在首条 jsExpressions 中初始化界面并绑定点击/键盘事件，不要依赖 DOMContentLoaded 或 window.onload。每次用户交互都必须可见地更新 DOM 状态；使用事件委托时通过 closest('button') 兼容内部子节点点击。",
  "需要异步初始化时，在初始化表达式中同步调用 window.piSandbox.waitUntil(initialize())，登记返回的 Promise。沙箱会等这些任务完成后才开放交互；普通点击处理和持续动画无需登记。",
].join("\n");
