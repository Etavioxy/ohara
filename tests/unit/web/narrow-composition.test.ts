import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const stylesheet = fileURLToPath(new URL("../../../app/render/app.css", import.meta.url));
const layout = fileURLToPath(new URL("../../../app/render/components/WorkspaceLayout.svelte", import.meta.url));

/**
 * `docs/app-experience.md` §Default composition: "The right region collapses as
 * the window narrows and the workspace becomes a single column, with the current
 * view taking the available width."
 *
 * The collapse is a rendering rule rather than a layout edit, so the two halves
 * live in different files: the stylesheet states when a column stops being
 * shown, and the component states which column that is. Checking only one of them
 * would pass while the behaviour was absent, which is what a unit check of the
 * derived layout can do — both regions are still in the snapshot by design.
 */
describe("the narrow-window composition", () => {
  it("hides a column at a named width rather than at a pixel literal in a component", async () => {
    const css = await readFile(stylesheet, "utf8");

    expect(css).toMatch(/@media\s*\(max-width:[^)]+\)/);
    expect(css).toMatch(/\.workspace-column\.hidden-narrow\s*\{\s*display:\s*none/);
  });

  it("keeps the column the reader is working in and hides the other", async () => {
    const source = await readFile(layout, "utf8");

    // Each side of a horizontal split carries its own hidden state, so the
    // surviving column is decided per split rather than once for the window.
    const hiddenMarks = source.match(/class:hidden-narrow=/g) ?? [];
    expect(hiddenMarks).toHaveLength(2);
    // The mark is tied to focus, not to position: "the right region" is the
    // reader's current view's column, and a fixed side would hide their work.
    expect(source).toMatch(/class:hidden-narrow=\{!holdsFocus\(node\.first\)\}/);
    expect(source).toMatch(/class:hidden-narrow=\{!holdsFocus\(node\.second\)\}/);
  });

  it("leaves the saved arrangement alone, so widening the window restores the column", async () => {
    // Nothing about the collapse reaches the reducer: `applyIntent` has no
    // viewport input, so the saved split is the same before and after a resize.
    const source = await readFile(layout, "utf8");

    for (const forbidden of ["matchMedia", "innerWidth", "clientWidth", "ResizeObserver"]) {
      expect(source, `${forbidden} would make the arrangement depend on the window`).not.toContain(forbidden);
    }
  });
});
