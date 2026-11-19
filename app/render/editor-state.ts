import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Text, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

export interface DocumentSelection { from: number; to: number }

export function markdownEditorExtensions(readOnly: boolean): Extension[] {
  return [
    markdown(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }), EditorView.lineWrapping,
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    ...(readOnly ? [] : [history(), keymap.of([...defaultKeymap, ...historyKeymap])]),
  ];
}

export function createMarkdownEditorState(
  text: string, selection: DocumentSelection, readOnly = false, extensions: Extension[] = [],
): EditorState {
  const doc = Text.of(text.split(/\r\n?|\n/));
  const clamp = (position: number): number => Number.isFinite(position)
    ? Math.max(0, Math.min(doc.length, Math.trunc(position))) : 0;
  return EditorState.create({
    doc, selection: { anchor: clamp(selection.from), head: clamp(selection.to) },
    extensions: [...markdownEditorExtensions(readOnly), ...extensions],
  });
}
