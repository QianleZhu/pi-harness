# 生成式 UI 优化待办清单

> 2026-12-01 创建并完成实施：按 P0（1–4）→ P1（5–7）顺序逐项推进生成式 UI（预置组件 `render_ui` 与沙箱 `render_sandbox_ui`）的稳定性、安全可观测性、交互体验与性能打磨。

## P0：核心稳定性、安全可观测性与交互规范

### 1. 沙箱流式预览门控 `cssComplete` 与非空 body

- [x] 在 `apps/web/src/components/ai/sandbox-ui/sandbox-ui.tsx` 中将预览挂载与推送条件收紧为 `cssComplete && Boolean(processPartialHtml(html).trim())`，避免模型乱序先输出 `html` 或仍在输出 `<head>` 时闪出无样式裸 HTML 或空白预览框。
- [x] 预览切换至最终交互 iframe 交接期间继续保持已渲染预览高度，消除高度闪跳。

### 2. 沙箱外链资源加载就绪时机、CSP/脚本错误可观测性与文档拼装修正

- [x] 在 `apps/web/src/components/ai/sandbox-ui/sandbox-html-builder.ts` 中将最终文档的 `ready` 信号调整为：`DOMContentLoaded` 立即开启 `observeHeight()`，待 `window.load`（配合 4 秒兜底超时防止单个慢外链资源拖死）再上报 `ready` 并执行初始化脚本，确保外链样式与 CDN 脚本就绪后再首帧测高和绑定交互。
- [x] 在最终桥接脚本中补充 `document.addEventListener("securitypolicyviolation", ...)` 与捕获阶段 `<script>`/`<link>` 资源加载失败监听，区分 `fatal` 与非阻断诊断错误上报给宿主卡片。
- [x] 修正 `buildFinalSandboxSrcDoc` 的文档拼装逻辑：显式区分整页 HTML 文档与片段（整页保留 `<html>`/`<body>` 属性并在 `<head>` 顶部注入 CSP/基础主题/桥接脚本、`</head>` 前用函数回调注入 CSS 避免 `$` 转义污染；片段补齐 `</head><body>...</body></html>`）。

### 3. 沙箱宿主桥接 `copyText` 反馈、错误透传与激活校验优化

- [x] 在 `apps/web/src/components/ai/sandbox-ui/sandbox-ui.tsx` 中为 `copyText` 成功补充 `toast.success("已复制到剪贴板")`，与 `render_ui` 保持一致体验。
- [x] 将 `perform()` 抛出的具体错误信息透传给 `reply(false, message)`，不再吞为笼统的 `"宿主操作失败"`。
- [x] 优化宿主侧激活校验：保留沙箱内 `navigator.userActivation.isActive` 检查以及宿主侧 `event.source`、`event.origin === "null"`、`token`、`hasRendered` 和 `document.activeElement === frame` 校验，避免异步回调中跨 frame 激活状态过期导致的误拦截。

### 4. 沙箱卡片操作栏上移至 Header 并复用 `AssistantCodeBlock` 查看源码

- [x] 将“查看源码 / 重新运行”按钮移至 `SandboxUi` 的卡片头部右侧（流式态展示 `TextShimmer` 进度，完成态展示紧凑操作按钮），`SandboxUiThreadMessage` 收敛为薄包装层。
- [x] 移除手写 `<pre>`，新增 `SandboxSourceInspector` 复用 `AssistantCodeBlock` 并按 HTML / CSS / JavaScript 分 Tab（面板独立渲染于 `<Tabs>` 外）展示高亮源码与一键复制能力。

## P1：渲染性能、状态保持与模型自纠体验

### 5. 预置组件 `render_ui` 虚拟滚动状态保持（LRU 缓存）

- [x] 新增 `apps/web/src/components/ai/generative-ui/generative-ui-state-cache.ts`，按 `cacheKey`（`message.id`）轻量 LRU 缓存表单/交互 `state`、`dirtyKeys` 与 `tabs` 选中项（上限 200 条）。
- [x] 在 `GenerativeUiThreadMessage`、`GenerativeUiSurface` 与 `GenerativeUiNodeRenderer` 中接入该缓存，确保长对话滚动卸载再挂载后用户填写内容与切换的 Tab 不丢失。

### 6. `GenerativeUiChart` / `SandboxUi` 渲染记忆化与防重复 `FINAL_EXEC`

- [x] 为 `GenerativeUiChart` 补充 `memo` 并用 `useMemo` 缓存 `chartData`，避免同一卡片内 `input` 打字更新 `state` 时反复重绘 Recharts SVG。
- [x] 为 `SandboxUi` 补充 `memo`，并在 `SandboxFrame` 内使用 `hasSentExecRef` 守卫 `FINAL_EXEC` 发送，消除父级重渲染触发的多余 `postMessage`。

### 7. `render_ui` 严格校验输出精准路径错误，提升模型自纠成功率

- [x] 在 `packages/tools/src/tools/generative-ui.ts` 中新增 `parseRenderUiDataWithDiagnostics`（保持 `parseRenderUiData` 对历史快照的宽容兼容）并从 `packages/agent-runtime/src/generative-ui.ts` 导出，严格模式校验失败时返回具体错误节点路径与原因。
- [x] 在 `createRenderUiTool().execute` 中将精准诊断信息包含在抛出的错误消息中，帮助模型在重试时一次修正。

## 验证与回归测试

- [x] 运行 `pnpm exec biome check --write`（10 个改动文件）：通过。
- [x] 运行 `@pi-harness/tools`、`@pi-harness/agent-runtime`、`@pi-harness/web` 的 `tsc --noEmit`：全部通过。
- [x] 运行自动化验证脚本与既有回归脚本：`GENERATIVE_UI_OPTIMIZATIONS_VERIFIED_OK`、`PHASE2_CLOSURE_VERIFICATION_OK`、`PHASE3_VERIFICATION_OK` 全部通过。
