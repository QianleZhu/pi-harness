import type { JSONContent } from "@tiptap/core";
import { marked, type Token, type Tokens } from "marked";

export interface ParsedFrontmatterDocument {
  body: string;
  description: string | null;
  hasFrontmatter: boolean;
  rawHeaderLines: readonly string[];
}

export function parseFrontmatterDocument(raw: string): ParsedFrontmatterDocument {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    return {
      body: normalized,
      description: null,
      hasFrontmatter: false,
      rawHeaderLines: [],
    };
  }
  const headerBlock = match[1] ?? "";
  const body = (match[2] ?? "").replace(/^\n+/, "");
  const lines = headerBlock.split("\n");
  let description: string | null = null;

  for (const line of lines) {
    const descMatch = /^description\s*:\s*(.*)$/.exec(line);
    if (descMatch) {
      description = (descMatch[1] ?? "").trim().replace(/^["']|["']$/g, "");
      break;
    }
  }

  return {
    body,
    description,
    hasFrontmatter: true,
    rawHeaderLines: lines,
  };
}

export function rebuildFrontmatterDocument(
  parsed: ParsedFrontmatterDocument,
  nextDescription: string | null,
  nextBody: string,
): string {
  if (!parsed.hasFrontmatter) return nextBody;
  let hasDescLine = false;
  const updatedLines = parsed.rawHeaderLines.map((line) => {
    if (/^description\s*:/.test(line)) {
      hasDescLine = true;
      return `description: ${(nextDescription ?? "").replace(/\r?\n/g, " ").trim()}`;
    }
    return line;
  });
  if (!hasDescLine && nextDescription !== null && nextDescription.trim().length > 0) {
    updatedLines.unshift(`description: ${nextDescription.replace(/\r?\n/g, " ").trim()}`);
  }
  const cleanBody = nextBody.replace(/^\n+/, "");
  return `---\n${updatedLines.join("\n")}\n---\n\n${cleanBody}`;
}

type TiptapMark = NonNullable<JSONContent["marks"]>[number];

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function makeTextNode(text: string, marks: readonly TiptapMark[]): JSONContent | null {
  if (!text) return null;
  return marks.length > 0 ? { marks: [...marks], text, type: "text" } : { text, type: "text" };
}

function inlineTokensToNodes(
  tokens: readonly Token[] | undefined,
  activeMarks: readonly TiptapMark[] = [],
): JSONContent[] {
  if (!tokens || tokens.length === 0) return [];
  const result: JSONContent[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens && textToken.tokens.length > 0) {
          result.push(...inlineTokensToNodes(textToken.tokens, activeMarks));
        } else {
          const lines = decodeHtmlEntities(textToken.text).split("\n");
          lines.forEach((line, index) => {
            if (index > 0) result.push({ type: "hardBreak" });
            const node = makeTextNode(line, activeMarks);
            if (node) result.push(node);
          });
        }
        break;
      }
      case "escape": {
        const node = makeTextNode(decodeHtmlEntities((token as Tokens.Escape).text), activeMarks);
        if (node) result.push(node);
        break;
      }
      case "strong": {
        result.push(
          ...inlineTokensToNodes((token as Tokens.Strong).tokens, [
            ...activeMarks,
            { type: "bold" },
          ]),
        );
        break;
      }
      case "em": {
        result.push(
          ...inlineTokensToNodes((token as Tokens.Em).tokens, [...activeMarks, { type: "italic" }]),
        );
        break;
      }
      case "del": {
        result.push(
          ...inlineTokensToNodes((token as Tokens.Del).tokens, [
            ...activeMarks,
            { type: "strike" },
          ]),
        );
        break;
      }
      case "codespan": {
        const node = makeTextNode(decodeHtmlEntities((token as Tokens.Codespan).text), [
          ...activeMarks,
          { type: "code" },
        ]);
        if (node) result.push(node);
        break;
      }
      case "link": {
        const linkToken = token as Tokens.Link;
        const linkMark: TiptapMark = {
          attrs: { href: linkToken.href },
          type: "link",
        };
        if (linkToken.tokens && linkToken.tokens.length > 0) {
          result.push(...inlineTokensToNodes(linkToken.tokens, [...activeMarks, linkMark]));
        } else {
          const node = makeTextNode(decodeHtmlEntities(linkToken.text), [...activeMarks, linkMark]);
          if (node) result.push(node);
        }
        break;
      }
      case "br": {
        result.push({ type: "hardBreak" });
        break;
      }
      default: {
        const raw = "raw" in token && typeof token.raw === "string" ? token.raw : "";
        const node = makeTextNode(decodeHtmlEntities(raw), activeMarks);
        if (node) result.push(node);
        break;
      }
    }
  }

  return result;
}

function listItemToNode(item: Tokens.ListItem): JSONContent {
  const children: JSONContent[] = [];
  let pendingInline: JSONContent[] = [];

  const flushInline = () => {
    if (pendingInline.length === 0) return;
    children.push({ content: pendingInline, type: "paragraph" });
    pendingInline = [];
  };

  for (const token of item.tokens) {
    if (token.type === "text") {
      const textToken = token as Tokens.Text;
      if (textToken.tokens && textToken.tokens.length > 0) {
        pendingInline.push(...inlineTokensToNodes(textToken.tokens));
      } else {
        pendingInline.push(...inlineTokensToNodes([token]));
      }
    } else if (
      token.type === "strong" ||
      token.type === "em" ||
      token.type === "codespan" ||
      token.type === "link" ||
      token.type === "del" ||
      token.type === "br"
    ) {
      pendingInline.push(...inlineTokensToNodes([token]));
    } else {
      flushInline();
      children.push(...blockTokensToNodes([token]));
    }
  }
  flushInline();

  if (children.length === 0) {
    children.push({ type: "paragraph" });
  }
  return { content: children, type: "listItem" };
}

function blockTokensToNodes(tokens: readonly Token[]): JSONContent[] {
  const nodes: JSONContent[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "heading": {
        const headingToken = token as Tokens.Heading;
        const level = Math.min(3, Math.max(1, headingToken.depth));
        const content = inlineTokensToNodes(headingToken.tokens);
        nodes.push({
          attrs: { level },
          ...(content.length > 0 ? { content } : {}),
          type: "heading",
        });
        break;
      }
      case "paragraph": {
        const paraToken = token as Tokens.Paragraph;
        const content = inlineTokensToNodes(paraToken.tokens);
        nodes.push({
          ...(content.length > 0 ? { content } : {}),
          type: "paragraph",
        });
        break;
      }
      case "blockquote": {
        const quoteToken = token as Tokens.Blockquote;
        const inner = blockTokensToNodes(quoteToken.tokens);
        nodes.push({
          content: inner.length > 0 ? inner : [{ type: "paragraph" }],
          type: "blockquote",
        });
        break;
      }
      case "list": {
        const listToken = token as Tokens.List;
        const items = listToken.items.map(listItemToNode);
        nodes.push({
          ...(listToken.ordered && typeof listToken.start === "number" && listToken.start !== 1
            ? { attrs: { start: listToken.start } }
            : {}),
          content:
            items.length > 0 ? items : [{ content: [{ type: "paragraph" }], type: "listItem" }],
          type: listToken.ordered ? "orderedList" : "bulletList",
        });
        break;
      }
      case "code": {
        const codeToken = token as Tokens.Code;
        nodes.push({
          attrs: { language: codeToken.lang || null },
          ...(codeToken.text.length > 0
            ? { content: [{ text: codeToken.text, type: "text" }] }
            : {}),
          type: "codeBlock",
        });
        break;
      }
      case "hr": {
        nodes.push({ type: "horizontalRule" });
        break;
      }
      default: {
        const raw = "raw" in token && typeof token.raw === "string" ? token.raw.trim() : "";
        if (raw.length > 0) {
          nodes.push({
            content: [{ text: raw, type: "text" }],
            type: "paragraph",
          });
        }
        break;
      }
    }
  }

  return nodes;
}

export function markdownToTiptapDoc(markdown: string): JSONContent {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { content: [{ type: "paragraph" }], type: "doc" };
  }
  const tokens = marked.lexer(normalized);
  const content = blockTokensToNodes(tokens);
  return {
    content: content.length > 0 ? content : [{ type: "paragraph" }],
    type: "doc",
  };
}

function serializeInline(nodes: readonly JSONContent[] | undefined): string {
  if (!nodes || nodes.length === 0) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type !== "text") return serializeInline(node.content);
      let text = node.text ?? "";
      const marks = node.marks ?? [];
      const hasCode = marks.some((mark) => mark.type === "code");

      if (hasCode) {
        const fence = text.includes("`") ? "``" : "`";
        text = `${fence}${text}${fence}`;
      }

      for (const mark of marks) {
        if (mark.type === "code") continue;
        if (mark.type === "bold") text = `**${text}**`;
        else if (mark.type === "italic") text = `*${text}*`;
        else if (mark.type === "strike") text = `~~${text}~~`;
        else if (mark.type === "link") {
          const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
          text = href ? `[${text}](${href})` : text;
        }
      }
      return text;
    })
    .join("");
}

function serializeList(node: JSONContent, ordered: boolean, indent: string): string {
  const items = node.content ?? [];
  const start =
    ordered && typeof node.attrs?.start === "number" && Number.isInteger(node.attrs.start)
      ? node.attrs.start
      : 1;

  return items
    .map((item, index) => {
      const marker = ordered ? `${start + index}. ` : "- ";
      const childIndent = `${indent}${" ".repeat(marker.length)}`;
      const blocks = item.content ?? [];
      if (blocks.length === 0) return `${indent}${marker}`;

      const renderedBlocks = blocks.map((child, childIndex) => {
        if (child.type === "bulletList") {
          return serializeList(child, false, childIndent);
        }
        if (child.type === "orderedList") {
          return serializeList(child, true, childIndent);
        }
        const rendered = serializeBlock(child, "");
        if (childIndex === 0) {
          return `${indent}${marker}${rendered.replace(/\n/g, `\n${childIndent}`)}`;
        }
        return rendered
          .split("\n")
          .map((line) => (line.length > 0 ? `${childIndent}${line}` : ""))
          .join("\n");
      });

      return renderedBlocks.join("\n");
    })
    .join("\n");
}

function serializeBlock(node: JSONContent, indent: string): string {
  switch (node.type) {
    case "heading": {
      const level =
        typeof node.attrs?.level === "number" ? Math.min(6, Math.max(1, node.attrs.level)) : 1;
      return `${indent}${"#".repeat(level)} ${serializeInline(node.content)}`.trimEnd();
    }
    case "paragraph": {
      return `${indent}${serializeInline(node.content)}`;
    }
    case "blockquote": {
      const inner = (node.content ?? []).map((child) => serializeBlock(child, "")).join("\n\n");
      return inner
        .split("\n")
        .map((line) => (line.length > 0 ? `${indent}> ${line}` : `${indent}>`))
        .join("\n");
    }
    case "bulletList": {
      return serializeList(node, false, indent);
    }
    case "orderedList": {
      return serializeList(node, true, indent);
    }
    case "codeBlock": {
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const codeText = (node.content ?? []).map((child) => child.text ?? "").join("");
      return `${indent}\`\`\`${language}\n${codeText}\n${indent}\`\`\``;
    }
    case "horizontalRule": {
      return `${indent}---`;
    }
    default: {
      return `${indent}${serializeInline(node.content)}`;
    }
  }
}

export function tiptapDocToMarkdown(doc: JSONContent): string {
  const blocks = doc.content ?? [];
  const lines = blocks.map((block) => serializeBlock(block, ""));
  return lines
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}
