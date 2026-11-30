/**
 * 提取 HTML 中所有已完整闭合的 `<style>...</style>` 片段，供流式预览阶段注入 `<head>`。
 */
export function extractCompleteStyles(html: string): string {
  const matches = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi);
  return matches ? matches.join("") : "";
}

/**
 * 清理流式累积中的原始 HTML，使其可安全注入预览沙箱的 `document.body.innerHTML`。
 *
 * 处理流水线（顺序不可颠倒）：
 * 1. 移除末尾未闭合的 HTML 标签片段（如 `<div class="fo`）
 * 2. 移除已完整的 `<style>` / `<script>` / `<head>` 块
 * 3. 移除尚未闭合的 `<style>` / `<script>` / `<head>` 块
 * 4. 移除末尾未闭合的 HTML 实体（如 `&amp`）
 * 5. 若包含 `<body>`，仅提取 body 内部内容；否则清理外层 doctype/html 包裹标签
 */
export function processPartialHtml(html: string): string {
  let result = html;

  result = result.replace(/<[^>]*$/, "");
  result = result.replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  result = result.replace(/<(style|script|head)\b[^>]*>[\s\S]*$/gi, "");
  result = result.replace(/&[a-zA-Z0-9#]*$/, "");

  const bodyMatch = result.match(/<body[^>]*>([\s\S]*)/i);
  if (bodyMatch) {
    result = bodyMatch[1] ?? "";
    result = result.replace(/<\/body>[\s\S]*/i, "");
    return result;
  }

  return result.replace(/<!doctype[^>]*>/gi, "").replace(/<\/?html[^>]*>/gi, "");
}

/**
 * 防止模型生成的 CSS 内含 `</style>` 提前闭合外层 `<style>` 标签。
 */
export function escapeStyleContent(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}
