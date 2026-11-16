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

/**
 * The window these checks read: the first one in the saved set.
 *
 * The name says which window rather than implying there is only one — the snapshot
 * keeps a set, and this build opens one, so a check that reads two windows is a
 * change to the helpers rather than something they silently misreport. That is the
 * one-window assumption stated once instead of repeated by every caller.
 */
function firstWindow(workspace: WorkspaceSnapshot): WindowLayout | undefined {
  return workspace.windows[0];
}

/** The root of the first window, or nothing when the snapshot has none. */
function rootOf(workspace: WorkspaceSnapshot): LayoutNode | undefined {
  return firstWindow(workspace)?.root;
}

/** The regions of the snapshot's first window. */
export function regionsOf(workspace: WorkspaceSnapshot): Extract<LayoutNode, { kind: "tabs" }>[] {
  const root = rootOf(workspace);
  return root === undefined ? [] : savedRegions(root);
}

/** Every view identity in the snapshot's first window, in visual order. */
export function pageIdsOf(workspace: WorkspaceSnapshot): string[] {
  return savedPageIds(rootOf(workspace));
}

/** Every view identity in a saved layout node, in visual order. */
export function savedPageIds(node: LayoutNode | undefined): string[] {
  if (node === undefined) return [];
  return node.kind === "tabs" ? node.viewIds : [...savedPageIds(node.first), ...savedPageIds(node.second)];
}
