"use client";

import { RichTextEditor } from "@agile-avocation/ui-pro/rich-text-editor";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Undo2,
} from "lucide-react";
import { useMemo, useRef } from "react";
import { markdownToTiptapDoc, tiptapDocToMarkdown } from "../utils/markdown-tiptap";

export interface MemoryMarkdownEditorProps {
  initialMarkdown: string;
  onChangeMarkdown: (markdown: string) => void;
  onSaveShortcut: () => void;
  placeholder?: string;
}

export function MemoryMarkdownEditor({
  initialMarkdown,
  onChangeMarkdown,
  onSaveShortcut,
  placeholder = "在这里直接书写内容，支持 # 标题、- 列表、> 引用、**加粗** 等 Markdown 语法…",
}: MemoryMarkdownEditorProps) {
  const initialDoc = useMemo(() => markdownToTiptapDoc(initialMarkdown), [initialMarkdown]);
  const saveShortcutRef = useRef(onSaveShortcut);
  saveShortcutRef.current = onSaveShortcut;

  const editorOptions = useMemo(
    () => ({
      editorProps: {
        handleKeyDown: (_view: unknown, event: KeyboardEvent) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            saveShortcutRef.current();
            return true;
          }
          return false;
        },
      },
    }),
    [],
  );

  return (
    <RichTextEditor
      className="flex flex-1 flex-col"
      defaultValue={initialDoc}
      editorOptions={editorOptions}
      placeholder={placeholder}
      onValueChange={(json) => {
        onChangeMarkdown(tiptapDocToMarkdown(json));
      }}
    >
      <RichTextEditor.Shell className="flex flex-1 flex-col border-0! bg-transparent! shadow-none!">
        <RichTextEditor.Toolbar
          aria-label="Markdown 编辑工具栏"
          className="border-b border-separator/60 bg-transparent! px-0! pt-0! pb-2.5!"
        >
          <RichTextEditor.ToolbarGroup>
            <RichTextEditor.ToggleButton command="heading-1" tooltip="一级标题">
              <Heading1 aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="heading-2" tooltip="二级标题">
              <Heading2 aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="heading-3" tooltip="三级标题">
              <Heading3 aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
          </RichTextEditor.ToolbarGroup>

          <RichTextEditor.ToolbarSeparator />

          <RichTextEditor.ToolbarGroup>
            <RichTextEditor.ToggleButton command="bold" tooltip="加粗">
              <Bold aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="italic" tooltip="斜体">
              <Italic aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="strike" tooltip="删除线">
              <Strikethrough aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="code" tooltip="行内代码">
              <Code aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
          </RichTextEditor.ToolbarGroup>

          <RichTextEditor.ToolbarSeparator />

          <RichTextEditor.ToolbarGroup>
            <RichTextEditor.ToggleButton command="bulletList" tooltip="无序列表">
              <List aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="orderedList" tooltip="有序列表">
              <ListOrdered aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="blockquote" tooltip="引用">
              <Quote aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
            <RichTextEditor.ToggleButton command="codeBlock" tooltip="代码块">
              <SquareCode aria-hidden className="size-4" />
            </RichTextEditor.ToggleButton>
          </RichTextEditor.ToolbarGroup>

          <RichTextEditor.ToolbarSeparator />

          <RichTextEditor.ToolbarGroup>
            <RichTextEditor.ActionButton action="undo" tooltip="撤销" variant="ghost">
              <Undo2 aria-hidden className="size-4" />
            </RichTextEditor.ActionButton>
            <RichTextEditor.ActionButton action="redo" tooltip="重做" variant="ghost">
              <Redo2 aria-hidden className="size-4" />
            </RichTextEditor.ActionButton>
          </RichTextEditor.ToolbarGroup>
        </RichTextEditor.Toolbar>

        <RichTextEditor.Content className="flex-1 [&_.rich-text-editor__prosemirror]:min-h-[380px] [&_.rich-text-editor__prosemirror]:px-0! [&_.rich-text-editor__prosemirror]:py-5! [&_.rich-text-editor__prosemirror]:text-[15px]! [&_.rich-text-editor__prosemirror]:leading-7!" />

        <RichTextEditor.Footer className="flex items-center justify-between border-t border-separator/50 bg-transparent! px-0! pt-3! pb-0! text-[11px] text-muted">
          <RichTextEditor.CharacterCount showWords />
          <span>Ctrl / ⌘ + S 保存</span>
        </RichTextEditor.Footer>
      </RichTextEditor.Shell>
    </RichTextEditor>
  );
}
