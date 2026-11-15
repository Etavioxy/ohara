/**
 * Reading a saved layout in a test.
 *
 * A saved arrangement is a tree of regions, and almost every check about the
 * default composition, focus and closing has to name the regions in it. The
 * walker is written once here rather than copied per test file: two copies is
 * how the two of them start answering differently about the same tree.
 *
 * The lifetime walker lives in the view model (`tabRegions`) because the shell
 * needs it at runtime; this one reads the saved snapshot, which is a different
 * tree with a different question.
 */

import type { LayoutNode, WorkspaceSnapshot, WindowLayout } from "../../app/link/workspace.js";

/** The tab regions of a saved layout, in visual order. */
export function savedRegions(node: LayoutNode): Extract<LayoutNode, { kind: "tabs" }>[] {
  return node.kind === "tabs" ? [node] : [...savedRegions(node.first), ...savedRegions(node.second)];
}

/** The regions of the snapshot's only window. */
export function regionsOf(workspace: WorkspaceSnapshot): Extract<LayoutNode, { kind: "tabs" }>[] {
  const window: WindowLayout | undefined = workspace.windows[0];
  return window === undefined ? [] : savedRegions(window.root);
}

/** Every view identity in a saved layout, in visual order. */
export function pageIdsOf(node: LayoutNode): string[] {
  return node.kind === "tabs" ? node.viewIds : [...pageIdsOf(node.first), ...pageIdsOf(node.second)];
}
