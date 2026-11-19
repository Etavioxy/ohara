<script lang="ts">
  import { untrack } from "svelte";
  import { Annotation, EditorSelection, Transaction } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";
  import { MergeView, unifiedMergeView } from "@codemirror/merge";
  import { createMarkdownEditorState, markdownEditorExtensions, type DocumentSelection } from "../editor-state.ts";

  interface Props {
    label: string;
    text: string;
    selection: DocumentSelection;
    comparison?: { base: string; layout: "split" | "unified" };
    onEdit?: (text: string) => void;
    onSelection?: (selection: DocumentSelection) => void;
  }

  let { label, text, selection, comparison, onEdit, onSelection }: Props = $props();
  let parent = $state<HTMLDivElement>();
  let editable = $state.raw<EditorView>();
  const externallySet = Annotation.define<boolean>();
  const collapseUnchanged = { margin: 3, minSize: 4 };

  $effect(() => {
    if (parent === undefined) return;
    const current = parent;
    if (comparison?.layout === "split") {
      const view = new MergeView({ parent: current,
        a: { doc: comparison.base, extensions: markdownEditorExtensions(true) },
        b: { doc: text, extensions: markdownEditorExtensions(true) },
        highlightChanges: true, gutter: true, collapseUnchanged,
      });
      return () => view.destroy();
    }
    if (comparison?.layout === "unified") {
      const view = new EditorView({ parent: current, state: createMarkdownEditorState(text, selection, true, [
        unifiedMergeView({ original: comparison.base, highlightChanges: true, gutter: true, mergeControls: false,
          allowInlineDiffs: true, collapseUnchanged }),
      ]) });
      return () => view.destroy();
    }
    const view = new EditorView({ parent: current, state: untrack(() => createMarkdownEditorState(text, selection, false, [
      EditorView.contentAttributes.of({ "aria-label": label }),
      EditorView.updateListener.of((update) => {
        if (update.transactions.some((transaction) => transaction.annotation(externallySet))) return;
        if (update.docChanged) onEdit?.(update.state.doc.toString());
        if (update.selectionSet) {
          const { from, to } = update.state.selection.main;
          onSelection?.({ from, to });
        }
      }),
    ])) });
    editable = view;
    return () => { editable = undefined; view.destroy(); };
  });

  $effect(() => {
    const view = editable;
    if (view === undefined || view.composing || text === view.state.doc.toString()) return;
    const next = view.state.toText(text);
    const clamp = (offset: number) => Number.isFinite(offset) ? Math.max(0, Math.min(next.length, Math.trunc(offset))) : 0;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: EditorSelection.single(clamp(selection.from), clamp(selection.to)),
      annotations: [externallySet.of(true), Transaction.addToHistory.of(false)],
    });
  });
</script>

<div bind:this={parent} class="min-w-0 rounded-md border" style="border-color: var(--color-border); font-family: var(--font-mono)"></div>
