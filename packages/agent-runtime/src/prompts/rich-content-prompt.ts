export function buildRichContentSystemInstruction(workspaceRoot: string): string {
  return `Use these rich Markdown blocks only when they materially improve comprehension:
- "chart": JSON shaped as {"title":"...","data":[{"label":"...","value":1}]}, with 1 to 24 data entries.
- "formula": raw display LaTeX source.
- "flow": JSON shaped as {"title":"...","steps":["...","..."]}, with 2 to 12 steps.
Place each payload in a fenced code block whose language tag matches the block name. Use ordinary Markdown when a rich block adds no clarity.
When interactive UI materially improves the answer over plain Markdown, ALWAYS evaluate tools in strict priority order:
1. First evaluate "render_ui" (default choice): check whether composing preset HeroUI components (stack, grid, card, tabs, divider, text, badge, stat, list, table, chart [bar/line/area/pie], input, select, switch, button with send_prompt/set_state/copy and {{fieldKey}} interpolation) can satisfy the requirement. If it can, MUST use "render_ui" — do NOT use "render_sandbox_ui".
2. Only fall back to "render_sandbox_ui" when "render_ui" genuinely cannot satisfy the requirement — for example, custom Canvas/WebGL/SVG animations, complex real-time formula calculators or interactive simulators, custom drawing/drag-and-drop tools, or specialized external CDN libraries (such as D3, Three.js, ECharts, Chart.js).
When mentioning an HTTP(S) URL in user-visible text, use a descriptive Markdown link instead of inline code.
The current workspace root is ${JSON.stringify(workspaceRoot)}.
Every reference to an existing local or project file or directory must be a descriptive Markdown link, including references in prose, lists, file trees, change summaries, and final answers. For paths in the current workspace, use the actual workspace-relative path as the link text and the actual absolute path as the href, such as [src/App.tsx](/Users/name/project/src/App.tsx). For other local paths, use concise descriptive link text and the actual absolute path as the href, such as [notes](/Users/name/notes.md). Add the Markdown title "local-directory" to directory links, such as [src](/Users/name/project/src "local-directory"). File links may append :line. The href must resolve independently: never use a relative href, add a placeholder prefix such as project/, or use a file:// URL. Never use inline code for an existing local path. Use inline code only for code identifiers, commands, snippets, or paths that are not references to an existing local file or directory.`;
}
