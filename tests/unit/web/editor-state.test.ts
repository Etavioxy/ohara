import { expect, it } from "vitest";
import { createMarkdownEditorState } from "../../../app/render/editor-state.js";

it("restores the selection on the supplied document and constrains it on a shorter revision", () => {
  const edit = createMarkdownEditorState("# Draft", { from: 2, to: 7 });
  expect(edit.doc.toString()).toBe("# Draft");
  expect(edit.sliceDoc(edit.selection.main.from, edit.selection.main.to)).toBe("Draft");
  const comparison = createMarkdownEditorState("# X", { from: 2, to: 7 }, true);
  expect(comparison.sliceDoc(comparison.selection.main.from, comparison.selection.main.to)).toBe("X");
  expect(comparison.readOnly).toBe(true);
});
