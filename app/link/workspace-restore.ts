import type { WorkspaceSnapshot } from "./workspace.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isDescriptor(value: unknown): value is Record<string, unknown> & { viewId: string } {
  if (!isObject(value) || !isIdentifier(value.viewId) || !isIdentifier(value.kind)
    || !(value.hostId === null || isIdentifier(value.hostId)) || !isObject(value.target) || !isObject(value.viewState)) return false;
  return [value.target.recordRef, value.target.revision, value.target.anchor, value.draftRef]
    .every((field) => field === undefined || typeof field === "string");
}

/** Validates saved topology before a shell can walk it or restore subscriptions. */
export function hasRestorableWorkspace(snapshot: unknown, profileId: WorkspaceSnapshot["profileId"]): boolean {
  if (!isObject(snapshot) || snapshot.profileId !== profileId || typeof snapshot.revision !== "number"
    || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0
    || !Array.isArray(snapshot.views) || !Array.isArray(snapshot.closedViews)
    || !Array.isArray(snapshot.windows) || snapshot.windows.length === 0 || !Array.isArray(snapshot.pendingRequestRefs)) return false;

  const descriptors = new Set<string>();
  for (const view of [...snapshot.views, ...snapshot.closedViews]) {
    if (!isDescriptor(view) || descriptors.has(view.viewId)) return false;
    descriptors.add(view.viewId);
  }
  if (snapshot.pinnedTabIds !== undefined && (!Array.isArray(snapshot.pinnedTabIds)
    || new Set(snapshot.pinnedTabIds).size !== snapshot.pinnedTabIds.length
    || !snapshot.pinnedTabIds.every((id: unknown) => isIdentifier(id) && descriptors.has(id)))) return false;
  if (!snapshot.pendingRequestRefs.every((ref: unknown) => isObject(ref) && isIdentifier(ref.hostId) && isIdentifier(ref.requestId))) return false;
  if (snapshot.navigation !== undefined) {
    if (!Array.isArray(snapshot.navigation)) return false;
    const histories = new Set<string>();
    for (const entry of snapshot.navigation) {
      if (!isObject(entry) || !isIdentifier(entry.viewId) || !descriptors.has(entry.viewId) || histories.has(entry.viewId)
        || !Array.isArray(entry.back) || !Array.isArray(entry.forward)
        || ![...entry.back, ...entry.forward].every((view) => isDescriptor(view) && view.viewId === entry.viewId)) return false;
      histories.add(entry.viewId);
    }
  }

  const windows = new Set<string>();
  const placed = new Set<string>();
  const closed = new Set(snapshot.closedViews.map((view) => view.viewId));
  for (const window of snapshot.windows) {
    if (!isObject(window) || !isIdentifier(window.windowId) || windows.has(window.windowId) || !isIdentifier(window.focusedGroupId)) return false;
    windows.add(window.windowId);
    const ids = new Set<string>();
    const pending: unknown[] = [window.root];
    let focusExists = false;
    while (pending.length > 0) {
      const node = pending.pop();
      if (!isObject(node) || !isIdentifier(node.id) || ids.has(node.id)) return false;
      ids.add(node.id);
      if (node.kind === "tabs") {
        if (!Array.isArray(node.viewIds) || (node.activeViewId !== undefined && !node.viewIds.includes(node.activeViewId))) return false;
        if (node.id === window.focusedGroupId) focusExists = true;
        for (const viewId of node.viewIds) {
          if (!isIdentifier(viewId) || placed.has(viewId) || closed.has(viewId)) return false;
          placed.add(viewId);
        }
      } else if (node.kind === "split") {
        if ((node.axis !== "horizontal" && node.axis !== "vertical") || typeof node.ratio !== "number"
          || !Number.isFinite(node.ratio) || node.ratio <= 0 || node.ratio >= 1) return false;
        pending.push(node.first, node.second);
      } else return false;
    }
    if (!focusExists) return false;
  }
  return snapshot.views.every((view) => placed.has(view.viewId));
}
