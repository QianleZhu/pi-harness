export const RENDER_UI_TOOL_DESCRIPTION = [
  "在对话时间线中渲染由预置 HeroUI 基础组件自由拼装而成的可交互界面。",
  "适用于需要结构化信息展示或轻交互的场景：指标卡片、对比看板、数据表格、基础图表（柱状/折线/面积/饼图）、选项卡、表单筛选、或带按钮触发下一轮对话的引导界面。",
  "组件树由 root 节点递归构成，支持的节点 type：",
  "- 布局容器：stack（direction: vertical|horizontal, gap, align, wrap, children）、grid（columns: 1-4, gap, children）、card（title, description, children, footer）、tabs（defaultTab, tabs: [{id, label, children}]）、divider。",
  "- 内容展示：text（content, variant: heading|subheading|body|muted|markdown）、badge（label, color: default|accent|success|warning|danger）、stat（label, value, description, trend: up|down|neutral, change）、list（items: [{title, description?, badge?}]）、table（columns: [{key, label}], rows: Record<string, string|number|boolean>[]）、chart（chartType: bar|line|area|pie, title?, data: [{label, value}]）。",
  "- 交互控件：input（fieldKey, label?, placeholder?, inputType?: text|number|textarea）、select（fieldKey, label?, placeholder?, options: [{value, label}]）、switch（fieldKey, label?, description?）、button（label, variant?: primary|secondary|tertiary|ghost|danger, action）。",
  "- 按钮 action 支持：send_prompt（点击后作为新用户消息触发下一轮对话，prompt 中可用 {{fieldKey}} 引用当前表单/开关状态）、set_state（更新本地 state[fieldKey]=value 实现纯前端交互）、copy（复制文本）。",
  "所有文本保持简洁清晰，不要在标题中使用 emoji；可通过 initialState 预设交互控件初始值。",
].join("\n");

export const RENDER_SANDBOX_UI_TOOL_DESCRIPTION = [
  "在隔离的沙箱 iframe 中渲染自定义 HTML + CSS + JavaScript 交互式界面。",
  "适用于预置组件无法表达的高自由度交互场景：自定义图表/Canvas/SVG 动画、计算器、交互模拟器、3D/D3/Chart.js 可视化面板或小型工具应用。",
  "安全边界：代码运行在无同源权限的沙箱 iframe（仅允许脚本，禁止 allow-same-origin），禁止使用 localStorage、sessionStorage、document.cookie、IndexedDB 或访问宿主机同源 API。",
  "允许在 html <head> 中通过 <script> 或 <link> 加载外部 CDN 库（如 Chart.js、D3、Three.js、ECharts 等）。",
  "如需与宿主应用交互，可调用全局异步桥接对象 window.piSandbox：",
  "- window.piSandbox.sendPrompt(prompt: string): Promise<void>（向当前会话发送新消息触发下一轮对话）",
  "- window.piSandbox.copyText(text: string): Promise<void>（复制文本到剪贴板）",
  "参数生成顺序极其关键，必须严格按以下顺序输出字段以支持流式渐进预览：",
  "1. title（简短标题）",
  "2. initialHeight（预估初始高度，单位 px，范围 120-1200）",
  "3. placeholderMessages（生成期间展示的 1-4 条简短进度文案）",
  "4. css（所有样式优先输出，CSS 完整后用户即可看到流式预览）",
  "5. html（页面结构，流式构建预览；内联交互请优先放到 jsFunctions/jsExpressions）",
  "6. jsFunctions（可复用的函数定义）",
  "7. jsExpressions（按顺序逐条执行的初始化与交互绑定表达式）",
  "初始化与重放契约：jsFunctions 和 jsExpressions 在最终 HTML DOM 就绪后执行，且在历史会话重新打开时也会重放。请直接在首条 jsExpressions 中初始化界面并绑定点击/键盘事件，不要依赖 DOMContentLoaded 或 window.onload。每次用户交互都必须可见地更新 DOM 状态；使用事件委托时通过 closest('button') 兼容内部子节点点击。",
].join("\n");
