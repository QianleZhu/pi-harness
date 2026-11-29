import type { GenerativeUiStateMap } from "@pi-harness/agent-runtime/generative-ui";

const TEMPLATE_TOKEN_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * 将文本或按钮 prompt 中的 `{{fieldKey}}` 占位符替换为当前交互状态值；
 * 未命中的 key 保留原占位符或为空字符串（由 keepMissing 控制）。
 */
export function interpolateGenerativeUiTemplate(
  template: string,
  state: GenerativeUiStateMap,
  keepMissing = true,
): string {
  if (!template.includes("{{")) return template;
  return template.replace(TEMPLATE_TOKEN_PATTERN, (match, rawKey: string) => {
    const value = state[rawKey];
    if (value === undefined) return keepMissing ? match : "";
    if (typeof value === "boolean") return value ? "是" : "否";
    return String(value);
  });
}
