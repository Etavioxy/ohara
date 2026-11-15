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

/** The root of the snapshot's only window, or nothing when it has none. */
function rootOf(workspace: WorkspaceSnapshot): LayoutNode | undefined {
  const window: WindowLayout | undefined = workspace.windows[0];
  return window?.root;
}

/** The regions of the snapshot's only window. */
export function regionsOf(workspace: WorkspaceSnapshot): Extract<LayoutNode, { kind: "tabs" }>[] {
  const root = rootOf(workspace);
  return root === undefined ? [] : savedRegions(root);
}

/** Every view identity in the snapshot's only window, in visual order. */
export function pageIdsOf(workspace: WorkspaceSnapshot): string[] {
  return savedPageIds(rootOf(workspace));
}

/** Every view identity in a saved layout node, in visual order. */
export function savedPageIds(node: LayoutNode | undefined): string[] {
  if (node === undefined) return [];
  return node.kind === "tabs" ? node.viewIds : [...savedPageIds(node.first), ...savedPageIds(node.second)];
}
