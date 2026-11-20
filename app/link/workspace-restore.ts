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

/**
 * One recorded session-organisation row.
 *
 * Both halves of the key are required: the execution identity is the host's, so
 * a row missing the host cannot be matched to the session it organises. The name
 * is a user's label and is optional — an unnamed session is still organisable.
 */
function isSessionArchiveEntry(value: unknown): boolean {
  return isObject(value) && isIdentifier(value.hostId) && isIdentifier(value.executionId)
    && typeof value.archived === "boolean"
    && (value.displayName === undefined || typeof value.displayName === "string");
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
  if (snapshot.sessionArchive !== undefined) {
    if (!Array.isArray(snapshot.sessionArchive) || !snapshot.sessionArchive.every(isSessionArchiveEntry)) return false;
    // One row per session: two rows for one key would let the default list and
    // the archived list each show the same session, or show it under two names.
    const sessions = new Set<string>();
    for (const entry of snapshot.sessionArchive) {
      const key = `${entry.hostId}\u0000${entry.executionId}`;
      if (sessions.has(key)) return false;
      sessions.add(key);
    }
  }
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
    if (window.sidebarVisible !== undefined && typeof window.sidebarVisible !== "boolean") return false;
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

  // A named window that is not in the saved set names nothing: the launch would
  // read it as a pending window this device never had, and the reader's focus
  // would be restored into a window that does not exist.
  if (snapshot.lastFocusedWindowId !== undefined && !windows.has(snapshot.lastFocusedWindowId as string)) return false;
  if (snapshot.pendingRestoreWindowIds !== undefined) {
    if (!Array.isArray(snapshot.pendingRestoreWindowIds)
      || new Set(snapshot.pendingRestoreWindowIds).size !== snapshot.pendingRestoreWindowIds.length) return false;
    for (const windowId of snapshot.pendingRestoreWindowIds) {
      if (!isIdentifier(windowId) || !windows.has(windowId)) return false;
    }
    // The window the launch restores is not pending: a set that names it would
    // ask for a window to be both on screen and waiting to be opened.
    if (snapshot.lastFocusedWindowId !== undefined && snapshot.pendingRestoreWindowIds.includes(snapshot.lastFocusedWindowId)) return false;
  }

  return snapshot.views.every((view) => placed.has(view.viewId));
}
