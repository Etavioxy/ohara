/**
 * The workspace layout engine.
 *
 * This module is pure: it takes a snapshot and an intent and returns the next
 * snapshot plus the one meaningful operation that intent recorded. It performs
 * no I/O, reads no clock and never replays a business action — restoring a view
 * restores what the view was showing, not what it once did.
 *
 * View identity is the unit of continuity. A duplicate view is a different view
 * identity with the same target, so its reading state is independent.
 */

import { sameRequest } from "./pending-requests.js";
import { readSearchCriteria, type SearchCriteria } from "./search-session.js";

export type ViewKind =
  | "home" | "run" | "fork" | "probe" | "memory" | "search"
  | "toolset" | "storage" | "configuration" | "presentation" | "editor";

export interface ViewTarget {
  recordRef?: string;
  revision?: string;
  anchor?: string;
}

export interface ViewDescriptor {
  viewId: string;
  hostId: string | null;
  kind: ViewKind;
  target: ViewTarget;
  viewState: Record<string, unknown>;
  draftRef?: string;
}

/** The execution identity a run-shaped view names, independent of its placement. */
export function executionTargetOf(view: ViewDescriptor | undefined): string | undefined {
  if (view === undefined || (view.kind !== "run" && view.kind !== "fork") || view.target.recordRef === undefined) return undefined;
  try {
    const ref = new URL(view.target.recordRef);
    if (ref.protocol !== "ohara:" || ref.hostname !== "execution") return undefined;
    return decodeURIComponent(ref.pathname.slice(1)) || undefined;
  } catch {
    return undefined;
  }
}

export interface TabsNode {
  kind: "tabs";
  id: string;
  viewIds: string[];
  activeViewId?: string;
}

export interface SplitNode {
  kind: "split";
  id: string;
  axis: "horizontal" | "vertical";
  ratio: number;
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = TabsNode | SplitNode;

export interface WindowLayout {
  windowId: string;
  root: LayoutNode;
  focusedGroupId: string;
  bounds?: { x: number; y: number; width: number; height: number };
  /**
   * Whether this window shows its navigation sidebar.
   *
   * Presentation state of one window, not of the arrangement: hiding the sidebar
   * gives its width to the tab area without closing a tab, so it never rewrites
   * the tiling tree. Absent means visible, which is how a snapshot written before
   * this field existed reads.
   */
  sidebarVisible?: boolean;
  /**
   * Which of the sidebar's three modes this window is showing.
   *
   * `docs/app-workspace.md` §Window controls: the three modes "share the panel, its scroll container and
   * the four state cases; they do not share a row". A window without the field starts in `index`,
   * which is the mode the reader has not chosen yet.
   */
  sidebarMode?: SidebarMode;
  /** The Index and Find-a-session filter this window is showing. */
  sessionFilter?: SessionFilter;
  /**
   * The Index groups this window has expanded.
   *
   * Grouped by source execution identity rather than by position: a group keeps its state when a
   * page arrives above it and the list reorders, which is the only reason the state is worth
   * keeping at all.
   */
  expandedSessionGroups?: string[];
}

/** The sidebar's three mutually exclusive modes, in the order the header lists them. */
export type SidebarMode = "index" | "session-search" | "recent";

/**
 * What a reader has narrowed the session list by.
 *
 * `text` is matched against what a row shows; `kind` and `startDateRange` are the closed set
 * `docs/app-workspace.md` §Workspace sidebar declares. The dates are inclusive local days, which the
 * composition root resolves to a half-open interval in the configured time zone — the pair is kept
 * as days here so a saved filter does not depend on the zone it was saved in.
 */
export interface SessionFilter {
  text: string;
  kind: "any" | "run" | "fork" | "chat";
  startDateRange?: { firstDay: string; lastDay: string };
}

/** A session filter that narrows nothing. */
export const EMPTY_SESSION_FILTER: SessionFilter = { text: "", kind: "any" };

interface ViewNavigation {
  viewId: string;
  back: ViewDescriptor[];
  forward: ViewDescriptor[];
}

/**
 * A session as the device knows it, independent of how it is labelled.
 *
 * The pair is the identity: the host issues the execution identity, and two
 * hosts may issue the same one. A display name is a user's label for a session,
 * so renaming never changes the key — otherwise renaming a session would move
 * its archive entry to a different session.
 */
export interface WorkspaceSessionKey {
  hostId: string;
  executionId: string;
}

/** How the device organises one session in the sidebar. */
export interface SessionArchiveEntry extends WorkspaceSessionKey {
  archived: boolean;
  displayName?: string;
}

export interface WorkspaceSnapshot {
  schemaVersion: number;
  revision: number;
  profileId: string;
  views: ViewDescriptor[];
  windows: WindowLayout[];
  /**
   * The window that most recently had focus.
   *
   * Recorded so a relaunch restores the window the reader was in rather than the
   * first one saved. It is a placement fact, so it lives beside the window list
   * rather than inside the view that happened to be showing.
   */
  lastFocusedWindowId?: string;
  /**
   * Saved windows this device has not opened.
   *
   * A saved window is not a live window: the launch restores one, and the rest
   * wait for an explicit restore. Their descriptors stay in `windows` so the
   * arrangement survives, and this set is what says which of them are not on
   * screen.
   */
  pendingRestoreWindowIds?: string[];
  /**
   * Closed views, most recently closed last.
   *
   * The descriptors are retained rather than their ids: an id alone cannot
   * restore what the view was showing.
   */
  closedViews: ViewDescriptor[];
  /**
   * Session organisation for this device.
   *
   * Archiving moves a session out of the default list while leaving its records,
   * tabs and execution untouched; it writes nothing to the host. It is a local
   * list fact, which is why it is here and not in the projection.
   */
  sessionArchive?: SessionArchiveEntry[];
  /** Placement preference by view identity, including tabs retained for reopening. */
  pinnedTabIds?: string[];
  navigation?: ViewNavigation[];
  /**
   * The objects this device opened, most recent write last.
   *
   * `docs/app-workspace.md` §Workspace sidebar: "Recent belongs to the device profile, keyed by
   * `(hostId, kind, logical target)` with the last explicit open location; it holds no record bodies
   * or excerpts." An entry is written only by an explicit successful open, so a restore or a
   * background refresh never adds one.
   */
  recent?: WorkspaceRecentEntry[];
  pendingRequestRefs: { hostId: string; requestId: string }[];
}

/** One object this device opened, keyed by what identifies it rather than by a display row. */
export interface WorkspaceRecentEntry {
  hostId: string;
  kind: "session" | "probe" | "memory" | "report";
  /** The logical authorized target: an execution, a Probe record, a Memory record or a report revision. */
  targetId: string;
  /** The open intent recorded at the last explicit open, so reopening needs no extra lookup. */
  open: Omit<ViewDescriptor, "viewId">;
  openedAt: string;
}

export type OpenPlacement = "current" | "tab" | "split-left" | "split-right" | "split-up" | "split-down" | "window";

export type ViewIntent =
  | { kind: "open"; viewId: string; view: Omit<ViewDescriptor, "viewId">; placement: OpenPlacement; duplicateView?: boolean }
  | { kind: "move"; viewId: string; destinationId: string; index: number }
  /**
   * Shows a view that is already in a region.
   *
   * Activating is not moving: a move changes where a view sits, while an
   * activation changes which view of that region is showing. Using one for the
   * other reorders the saved layout when the user meant to switch tabs.
   */
  | { kind: "activate"; viewId: string }
  /**
   * Re-points a view at the resource it now shows.
   *
   * A dataset replacement gives the run a new identity, so the views reading it
   * must follow. Retargeting keeps the view's identity and reading state: the
   * user did not open a different view, the resource behind the one they had
   * moved.
   */
  | { kind: "retarget"; viewId: string; recordRef: string }
  | { kind: "close"; viewId: string }
  | { kind: "pin_tab"; viewId: string; pinned: boolean }
  | { kind: "close_tabs"; groupId: string; mode: "others" | "unpinned"; keepViewId?: string }
  | { kind: "restore_closed" }
  /**
   * A submission that has been sent and not yet settled.
   *
   * The identity is minted by the client before the request leaves, so it exists
   * while the outcome is still unknown — a reference written only after the
   * response arrives has nothing recorded for the loss it exists to survive. A lost
   * response is therefore reconciled by reading that identity again rather than by
   * submitting a second action.
   * It is recorded in the snapshot — the structure a device profile persists —
   * rather than in a map beside it, so retaining it survives whatever stores the
   * snapshot. This build stores no snapshot yet; that gap is recorded rather than
   * papered over here.
   */
  | { kind: "request_submitted"; hostId: string; requestId: string }
  /**
   * The host reported what became of a submission.
   *
   * The host is named as well as the request, because request identity is the
   * pair: two hosts may issue the same id, and an outcome from one says nothing
   * about the other's request.
   */
  | { kind: "request_settled"; hostId: string; requestId: string }
  | { kind: "navigate"; viewId: string; direction: "back" | "forward" }
  | { kind: "search_filters"; viewId: string; criteria: SearchCriteria }
  /**
   * Organises one session in the default list or out of it.
   *
   * Archiving is local: it changes which list shows the session, not the
   * session's records, its execution state or any tab that has it open. The key
   * is the host's execution identity, so the entry that moves is the one the
   * user pointed at even if they renamed it first.
   */
  | { kind: "session_archive"; sessionKey: WorkspaceSessionKey; archived: boolean; displayName?: string }
  /**
   * Rebuilds the window set and tiling at the default composition.
   *
   * The views survive with their targets and reading state: this resets where they
   * sit, not what the reader was reading. It is one of three independent clearing
   * entries in `docs/app-workspace.md` §Clearing local state, and it touches no host
   * record.
   */
  | { kind: "restore_default_layout" }
  /**
   * Drops the interface history the snapshot holds.
   *
   * Closed views and navigation records go; drafts and host records do not, and
   * neither do the tabs the reader has open.
   */
  | { kind: "clear_history" };

/** A layout intent changes arrangement, not which view is showing. */
export type LayoutIntent = { kind: "resize"; groupId: string; ratio: number };

/**
 * A shell intent changes how one window presents itself.
 *
 * It is separate from `ViewIntent` because it changes no view and no tree: the
 * sidebar is shell furniture beside the layout, so showing or hiding it leaves
 * every tab, every group and every target untouched.
 */
export type WorkspaceShellIntent =
  | { kind: "set_sidebar_visible"; windowId: string; visible: boolean }
  | { kind: "set_sidebar_mode"; windowId: string; mode: SidebarMode }
  | { kind: "set_session_filter"; windowId: string; filter: SessionFilter }
  | { kind: "set_session_group_expanded"; windowId: string; groupId: string; expanded: boolean };

export type WorkspaceIntent = ViewIntent | LayoutIntent | WorkspaceShellIntent;

export type WorkspaceOperationKind =
  | "page_open" | "page_close" | "page_move" | "navigate"
  | "layout_change" | "filter_change" | "selection_change" | "retarget"
  | "session_archive" | "history_cleared"
  | "draft_saved" | "request_submitted" | "request_settled";

export interface WorkspaceOperation {
  operationId: string;
  at: string;
  kind: WorkspaceOperationKind;
  viewId?: string;
  subjectRef?: string;
  /**
   * The host the request was submitted to.
   *
   * Carried beside `requestId` because the journal is what a replay reads back,
   * and a settlement replayed by request id alone could name another host's
   * request — the pair is the identity, so the record has to be able to hold it.
   */
  hostId?: string;
  requestId?: string;
}

export interface IntentContext {
  at: string;
  operationId: string;
}

export interface IntentResult {
  snapshot: WorkspaceSnapshot;
  operation?: WorkspaceOperation;
  /** A capability this engine does not implement yet; the snapshot is unchanged. */
  unsupported?: string;
}

const SCHEMA_VERSION = 1;
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;
const DEFAULT_RATIO = 0.5;
const HOME_PAGE_ID = "view-home";
export const DEFAULT_DOCUMENTS_SPLIT_ID = "split-1";

export function emptyWorkspace(profileId: string): WorkspaceSnapshot {
  // The default composition is three regions: the execution rail holds sessions
  // and navigation, the focused column holds the run the reader is looking at,
  // and the third column holds documents and results until it is needed. The
  // rail lives in the shell rather than the saved layout, so the saved tree is
  // the two content columns beside it.
  //
  // The third column starts empty rather than holding a placeholder view: an
  // empty region is a valid arrangement, and a placeholder would be a tab the
  // reader never opened.
  const home: ViewDescriptor = { viewId: HOME_PAGE_ID, hostId: null, kind: "home", target: {}, viewState: {} };
  const middle: TabsNode = { kind: "tabs", id: "group-1", viewIds: [home.viewId], activeViewId: home.viewId };
  const right: TabsNode = { kind: "tabs", id: "group-2", viewIds: [] };
  const columns: SplitNode = {
    kind: "split", id: DEFAULT_DOCUMENTS_SPLIT_ID, axis: "horizontal", ratio: DEFAULT_RATIO, first: middle, second: right,
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    profileId,
    views: [home],
    windows: [{ windowId: "window-1", root: columns, focusedGroupId: middle.id }],
    lastFocusedWindowId: "window-1",
    closedViews: [],
    pendingRequestRefs: [],
  };
}

export function openView(snapshot: WorkspaceSnapshot, intent: Extract<ViewIntent, { kind: "open" }>, context: IntentContext): IntentResult {
  if (intent.placement === "window") {
    // A second native window is a desktop capability; silently opening a tab
    // instead would misreport where the view went.
    return { snapshot, unsupported: "window_placement" };
  }

  const existing = intent.duplicateView === true
    ? undefined
    : snapshot.views.find((view) => sameTarget(view, intent.view));

  if (existing !== undefined) {
    const activated = activate(snapshot, existing.viewId);
    return { snapshot: activated, operation: operation(context, "page_open", existing.viewId) };
  }

  const viewId = uniquePageId(snapshot, intent.viewId);
  const descriptor: ViewDescriptor = { viewId, ...descriptorOf(intent.view) };

  if (intent.placement === "current") {
    const window = activeWindow(snapshot);
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const current = group.activeViewId === undefined ? undefined : snapshot.views.find((view) => view.viewId === group.activeViewId);
    if (current !== undefined && !snapshot.pinnedTabIds?.includes(current.viewId)) {
      const history = viewHistory(snapshot, current.viewId);
      return replaceView(snapshot, { ...descriptor, viewId: current.viewId }, {
        ...history, back: [...history.back, current], forward: [],
      }, context);
    }
  }

  const views = [...snapshot.views, descriptor];
  const windows = intent.placement === "tab" || intent.placement === "current"
    ? addToFocusedGroup(snapshot.windows, viewId)
    : splitFocusedGroup(snapshot.windows, viewId, intent.placement);

  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, views, windows, recent: withRecent(snapshot, descriptor, context) },
    operation: operation(context, "page_open", viewId),
  };
}

/**
 * Recent after an explicit open, or the same list when the view is not a Recent object.
 *
 * `docs/app-workspace.md` §Workspace sidebar: an entry is written "only by an explicit successful
 * open", and Home, Configuration and Search "are not Recent objects, so opening them writes
 * nothing". Reopening the same logical target "moves its existing entry to the top and replaces its
 * open intent instead of adding a row", so the key is `(hostId, kind, target)` and not the view
 * identity — two views reading one session are one Recent entry.
 *
 * The list is ordered by append: a target already present is removed and then added, so it is last,
 * and the entry keeps the position this intent gave it rather than relying on a timestamp.
 *
 * This is reached from `openView` alone. Restoring a closed view, activating an existing tab and a
 * background refill all leave the list alone, which is what makes "explicit" mean something. A view
 * whose open the host refused is not "successful" and never gets here: its open resolves without a
 * view, so there is nothing for this call to record.
 */
function withRecent(
  snapshot: WorkspaceSnapshot,
  view: Omit<ViewDescriptor, "viewId">,
  context: IntentContext,
): WorkspaceRecentEntry[] | undefined {
  const kind = recentKindOf(view);
  if (kind === undefined) return snapshot.recent;
  const targetId = recentTargetOf(view);
  if (targetId === undefined) return snapshot.recent;
  // Recent is keyed by host as well as by target: `docs/app-workspace.md` §Workspace sidebar keys it
  // by `(hostId, kind, logical target)`, because two hosts may issue the same identity. A view with
  // no host is host-independent — only setup and Home are — and it is not a Recent object anyway.
  const hostId = view.hostId;
  if (hostId === null) return snapshot.recent;
  const entries = (snapshot.recent ?? []).filter((entry) =>
    !(entry.kind === kind && entry.targetId === targetId && entry.hostId === hostId));
  return [...entries, { hostId, kind, targetId, open: descriptorOf(view), openedAt: context.at }];
}

/**
 * A view descriptor's contents as the snapshot keeps them.
 *
 * The snapshot is what a device profile persists — `docs/app-workspace.md` §State and meaningful
 * operations stores it in IndexedDB — and a store records a value, not a reference. Keeping the
 * caller's objects inside it makes the saved layout depend on what the caller does next, and the
 * render layer's objects are not storable at all: Svelte's `$state` proxy fails `structuredClone`,
 * so `IDBObjectStore.put` threw on every save after a session was opened from the sidebar and the
 * workspace stopped persisting without naming the write that failed.
 *
 * Copied field by field rather than cloned wholesale: `structuredClone` refuses a proxy instead of
 * reading through it, and a proxy is the input whose safety this exists to establish.
 */
function descriptorOf(view: Omit<ViewDescriptor, "viewId">): Omit<ViewDescriptor, "viewId"> {
  return {
    hostId: view.hostId,
    kind: view.kind,
    target: { ...view.target },
    viewState: { ...view.viewState },
    ...(view.draftRef === undefined ? {} : { draftRef: view.draftRef }),
  };
}

/** The Recent category a view belongs to, or nothing when it is not a Recent object. */
function recentKindOf(view: Omit<ViewDescriptor, "viewId">): WorkspaceRecentEntry["kind"] | undefined {
  switch (view.kind) {
    case "run":
    case "fork":
      return "session";
    case "probe":
      return "probe";
    case "memory":
      return "memory";
    case "presentation":
      return "report";
    // Home, Configuration, Search, Storage, Toolset and the editor are surfaces rather than objects
    // this device opened: `docs/app-workspace.md` §Workspace sidebar names the first three and the
    // rest are the shell around them.
    default:
      return undefined;
  }
}

/**
 * The logical target a Recent entry is keyed by.
 *
 * The contract's key is the target, and for a report it says the target is a report *revision*: two
 * revisions of one report are two things the reader opened, so a key that collapsed them would make
 * reopening one revision reopen the other.
 *
 * The revision is applied through the reference's own query string rather than by concatenation: a
 * reference may already carry one, and appending would produce a second `revision` parameter that
 * names neither. A reference that does not parse as a URL has no query string to set and no
 * established fragment form either, so it records no target at all — the same answer
 * `executionTargetOf` gives an unparseable execution reference. Inventing a spelling here would put
 * an identity in the snapshot that nothing else in the build can read back.
 */
function recentTargetOf(view: Omit<ViewDescriptor, "viewId">): string | undefined {
  const session = view.kind === "run" || view.kind === "fork"
    ? executionTargetOf({ ...view, viewId: "" })
    : undefined;
  if (session !== undefined) return session;
  const reference = view.target.recordRef;
  if (reference === undefined) return undefined;
  const revision = view.target.revision;
  if (revision === undefined) return reference;
  try {
    const url = new URL(reference);
    url.searchParams.set("revision", revision);
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Whether two filter sets describe the same query. */
function sameSearchCriteria(left: SearchCriteria, right: SearchCriteria): boolean {
  // Order-independent for the lists: two selections made in a different order are one query.
  const normalized = (criteria: SearchCriteria): string => JSON.stringify({
    text: criteria.text,
    kind: criteria.kind ?? null,
    kinds: [...(criteria.kinds ?? [])].sort(),
    tagKeys: [...(criteria.tagKeys ?? [])].sort(),
    tagMode: criteria.tagMode ?? "all",
    date: criteria.date ?? null,
  });
  return normalized(left) === normalized(right);
}

export function applyIntent(snapshot: WorkspaceSnapshot, intent: WorkspaceIntent, context: IntentContext): IntentResult {
  switch (intent.kind) {
    case "open":
      return openView(snapshot, intent, context);
    case "close":
      return closePage(snapshot, intent.viewId, context);
    case "move":
      return movePage(snapshot, intent, context);
    case "activate":
      return activatePage(snapshot, intent.viewId, context);
    case "retarget":
      return retargetView(snapshot, intent, context);
    case "pin_tab": {
      if (!snapshot.views.some((view) => view.viewId === intent.viewId)) return { snapshot };
      const pins = new Set(snapshot.pinnedTabIds);
      if (pins.has(intent.viewId) === intent.pinned) return { snapshot };
      if (intent.pinned) pins.add(intent.viewId);
      else pins.delete(intent.viewId);
      return { snapshot: { ...snapshot, revision: snapshot.revision + 1, pinnedTabIds: [...pins] },
        operation: operation(context, "layout_change", intent.viewId) };
    }
    case "close_tabs": {
      const group = findGroup(activeWindow(snapshot).root, intent.groupId);
      if (!group || (intent.mode === "others" && !group.viewIds.includes(intent.keepViewId ?? ""))) return { snapshot };
      const candidates = group.viewIds.filter((id) => id !== intent.keepViewId && !snapshot.pinnedTabIds?.includes(id));
      if (candidates.length === 0) return { snapshot };
      // Keep the previously active tab at the top of reopen history if it was closed.
      const closing = candidates.filter((id) => id !== group.activeViewId);
      if (group.activeViewId && candidates.includes(group.activeViewId)) closing.push(group.activeViewId);
      const next = closing.reduce((state, id) => closePage(state, id, context).snapshot, snapshot);
      return { snapshot: { ...next, revision: snapshot.revision + 1 }, operation: operation(context, "page_close") };
    }
    case "restore_closed":
      return restoreClosed(snapshot, context);
    case "request_submitted":
      return recordRequest(snapshot, intent.hostId, intent.requestId, context);
    case "request_settled":
      return settleRequest(snapshot, intent.hostId, intent.requestId, context);
    case "resize":
      return resize(snapshot, intent, context);
    case "navigate":
      return navigateView(snapshot, intent, context);
    case "search_filters": {
      const view = snapshot.views.find((candidate) => candidate.viewId === intent.viewId);
      const criteria = readSearchCriteria({ ...intent.criteria });
      if (view?.kind !== "search" || criteria === undefined) return { snapshot, unsupported: "search_filters" };
      const previous = readSearchCriteria(view.viewState);
      /**
       * Every filter counts as a change, not only the text.
       *
       * Comparing text alone would treat a new tag, a flipped mode or a date range as no change,
       * so the results would stay narrowed by the old filter while the view state claimed the new
       * one — and the journal would not record a filter change the reader did make.
       */
      const unchanged = previous !== undefined && sameSearchCriteria(previous, criteria);
      if (unchanged) return { snapshot };
      const views = snapshot.views.map((candidate) => candidate === view ? { ...view, viewState: { ...criteria } } : candidate);
      return { snapshot: { ...snapshot, revision: snapshot.revision + 1, views }, operation: operation(context, "filter_change", view.viewId) };
    }
    case "session_archive":
      return archiveSession(snapshot, intent, context);
    case "set_sidebar_visible":
      return setSidebarVisible(snapshot, intent, context);
    case "set_sidebar_mode":
      return setSidebarMode(snapshot, intent, context);
    case "set_session_filter":
      return setSessionFilter(snapshot, intent, context);
    case "set_session_group_expanded":
      return setSessionGroupExpanded(snapshot, intent, context);
    case "restore_default_layout":
      return restoreDefaultLayout(snapshot, context);
    case "clear_history":
      return clearHistory(snapshot, context);
  }
}

/**
 * What one clear entry would delete, listed before it runs.
 *
 * `docs/app-workspace.md` §Clearing local state: "Each entry lists the categories and
 * counts it will delete before it runs, and reports the actual scope afterwards." A
 * preview is a separate call from the act so a reader can see the scope, and so the
 * count is computed from the same snapshot the act applies to.
 */
export interface ClearScope {
  categories: { label: string; count: number }[];
}

/** The scope clearing the interface history would remove. */
export function historyClearScope(snapshot: WorkspaceSnapshot): ClearScope {
  return {
    categories: [
      // The journal is not in the snapshot: it lives in the persistence layer, which
      // the composition root owns. Its size is reported there, so this scope names the
      // parts the snapshot holds and does not invent a journal count.
      { label: "Closed views", count: snapshot.closedViews.length },
      { label: "Navigation records", count: snapshot.navigation?.length ?? 0 },
      // `docs/app-workspace.md` §Clearing local state lists Recent among what this entry
      // deletes, so a reader who is told the scope sees it counted.
      { label: "Recent", count: snapshot.recent?.length ?? 0 },
    ],
  };
}

/** The scope restoring the default layout would reset. */
export function layoutResetScope(snapshot: WorkspaceSnapshot): ClearScope {
  const regions = snapshot.windows.reduce((total, window) => total + countGroups(window.root), 0);
  return {
    categories: [
      { label: "Windows", count: snapshot.windows.length },
      { label: "Tab groups", count: regions },
      { label: "Tabs", count: snapshot.views.length },
    ],
  };
}

/**
 * Resets the window set and tiling to the default composition.
 *
 * `docs/app-workspace.md`: this entry "resets windows and tiling to the default
 * composition, keeping views and their reading state unless the user also chooses to
 * close them". So the views survive with their targets and state, and only their
 * placement and the window set are rebuilt: a reader who resets the layout has not
 * asked to lose what they were reading.
 */
function restoreDefaultLayout(snapshot: WorkspaceSnapshot, context: IntentContext): IntentResult {
  if (snapshot.windows.length === 0) return { snapshot, unsupported: "no_window" };
  const restored = emptyWorkspace(snapshot.profileId);
  // The views keep their identity and reading state; the default composition's own
  // home view is the only one the reset introduces, and only when the reader has none.
  const existing = snapshot.views;
  const home = restored.views[0]!;
  const views = existing.length === 0 ? [home] : existing;
  const placed = existing.length === 0 ? new Set([home.viewId]) : new Set(existing.map((view) => view.viewId));
  // A view the reader had open is placed in the focused group, in its saved order. The
  // default composition's empty documents column is kept, so the arrangement a reader
  // resets to is the one the application starts with.
  const window = restored.windows[0]!;
  const focused = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
  // Every saved view goes into the focused group in its saved order. The documents
  // column stays empty, which is what the default composition starts with.
  const root = placeInGroup(window.root, focused.id, [...placed]);
  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      views,
      windows: [{ ...window, root }],
      lastFocusedWindowId: window.windowId,
      pendingRestoreWindowIds: [],
      // Navigation describes where a view has been, and the reset moves the view. The
      // history is kept: the contract's Clear history entry is what removes it, and a
      // layout reset that also dropped it would do two entries' work under one name.
    },
    operation: operation(context, "layout_change"),
  };
}

/** Places every saved view in one group, keeping their order and activating the first. */
function placeInGroup(node: LayoutNode, groupId: string, viewIds: string[]): LayoutNode {
  if (node.kind === "tabs") {
    if (node.id !== groupId) return node;
    return { ...node, viewIds, ...(viewIds.length === 0 ? {} : { activeViewId: viewIds[0]! }) };
  }
  return { ...node, first: placeInGroup(node.first, groupId, viewIds), second: placeInGroup(node.second, groupId, viewIds) };
}

/**
 * Removes the interface history the snapshot holds.
 *
 * `docs/app-workspace.md`: Clear history removes "interface-operation journal, closed
 * views, window history, navigation records" and Recent, and does not remove drafts or host
 * records. The journal itself is the persistence layer's, which is why it is dropped
 * there; what this function owns is the part in the snapshot.
 */
function clearHistory(snapshot: WorkspaceSnapshot, context: IntentContext): IntentResult {
  const empty = snapshot.closedViews.length === 0
    && (snapshot.navigation?.length ?? 0) === 0
    && (snapshot.pinnedTabIds?.length ?? 0) === 0
    && (snapshot.recent?.length ?? 0) === 0;
  if (empty) return { snapshot };
  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      closedViews: [],
      navigation: [],
      // Recent is history too: it says what this device opened, which is the same kind of record
      // the closed views and the navigation are. It is written as an empty list rather than left
      // off, so a reader can tell "cleared" from "this snapshot predates Recent".
      recent: [],
      // A pin is a placement preference rather than history, and the entry does not
      // list it: clearing history must not unpin the tabs a reader pinned.
      pinnedTabIds: snapshot.pinnedTabIds,
    },
    operation: operation(context, "history_cleared"),
  };
}

function countGroups(node: LayoutNode): number {
  return node.kind === "tabs" ? 1 : countGroups(node.first) + countGroups(node.second);
}

/**
 * Records whether one window shows its sidebar.
 *
 * The window named is the one the caller's shell belongs to, so two windows keep
 * independent choices. The tiling tree is not touched: the sidebar is beside the
 * layout, and hiding it gives width back to the tabs rather than closing one.
 */
function setSidebarVisible(
  snapshot: WorkspaceSnapshot,
  intent: Extract<WorkspaceShellIntent, { kind: "set_sidebar_visible" }>,
  context: IntentContext,
): IntentResult {
  const window = snapshot.windows.find((candidate) => candidate.windowId === intent.windowId);
  if (window === undefined) return { snapshot, unsupported: "unknown_window" };
  const visible = window.sidebarVisible ?? true;
  if (visible === intent.visible) return { snapshot };
  const windows = snapshot.windows.map((candidate) => candidate === window
    ? { ...window, sidebarVisible: intent.visible }
    : candidate);
  // A presentation change is still a change a reload has to reproduce, so it is
  // journalled with the rest of the interface's meaningful operations.
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, windows },
    operation: operation(context, "layout_change"),
  };
}

/**
 * Which mode the sidebar shows, and what it is narrowed by.
 *
 * `docs/app-workspace.md` §Window controls: the three states are "device-local, owned by one
 * window, saved through Workspace State, and restored with that window... Changing any of them is
 * not a navigation and creates no view." So each of these is journalled as a layout change, which
 * is the operation a restore reads back, and none of them touches the tree or a view's target.
 */
function setSidebarMode(
  snapshot: WorkspaceSnapshot,
  intent: Extract<WorkspaceShellIntent, { kind: "set_sidebar_mode" }>,
  context: IntentContext,
): IntentResult {
  return updateWindow(snapshot, intent.windowId, (window) => {
    // An absent mode is `index`, so choosing `index` on a window that never chose is no change.
    if ((window.sidebarMode ?? "index") === intent.mode) return undefined;
    return { ...window, sidebarMode: intent.mode };
  }, context);
}

function setSessionFilter(
  snapshot: WorkspaceSnapshot,
  intent: Extract<WorkspaceShellIntent, { kind: "set_session_filter" }>,
  context: IntentContext,
): IntentResult {
  const filter = readSessionFilter(intent.filter);
  if (filter === undefined) return { snapshot, unsupported: "set_session_filter" };
  return updateWindow(snapshot, intent.windowId, (window) => {
    // A filter that narrows nothing is the absent filter, so a window that has never narrowed
    // does not gain a row for it — and one that is cleared returns to having none.
    const previous = readSessionFilter(window.sessionFilter) ?? EMPTY_SESSION_FILTER;
    if (sameSessionFilter(previous, filter)) return undefined;
    return { ...window, sessionFilter: narrows(filter) ? filter : undefined };
  }, context);
}

function setSessionGroupExpanded(
  snapshot: WorkspaceSnapshot,
  intent: Extract<WorkspaceShellIntent, { kind: "set_session_group_expanded" }>,
  context: IntentContext,
): IntentResult {
  if (intent.groupId.length === 0) return { snapshot, unsupported: "set_session_group_expanded" };
  return updateWindow(snapshot, intent.windowId, (window) => {
    const expanded = new Set(window.expandedSessionGroups ?? []);
    if (expanded.has(intent.groupId) === intent.expanded) return undefined;
    if (intent.expanded) expanded.add(intent.groupId);
    else expanded.delete(intent.groupId);
    return { ...window, expandedSessionGroups: [...expanded] };
  }, context);
}

/**
 * Applies one window's change, or reports that nothing changed.
 *
 * The unchanged case returns the snapshot untouched rather than a copy with an advanced revision:
 * a restore replayed from the journal would otherwise report a change the reader never made, and a
 * saved snapshot would grow a revision per no-op intent.
 */
function updateWindow(
  snapshot: WorkspaceSnapshot,
  windowId: string,
  change: (window: WindowLayout) => WindowLayout | undefined,
  context: IntentContext,
): IntentResult {
  const window = snapshot.windows.find((candidate) => candidate.windowId === windowId);
  if (window === undefined) return { snapshot, unsupported: "unknown_window" };
  const next = change(window);
  if (next === undefined) return { snapshot };
  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      windows: snapshot.windows.map((candidate) => candidate === window ? next : candidate),
    },
    operation: operation(context, "layout_change"),
  };
}

/** Whether a filter leaves anything to narrow by. */
function narrows(filter: SessionFilter): boolean {
  return filter.text.length > 0 || filter.kind !== "any" || filter.startDateRange !== undefined;
}

/**
 * Reads a stored filter, dropping anything that is not the closed set.
 *
 * The snapshot is device-local storage, which an older build or a hand-edited profile can leave in
 * a shape this one does not expect; reading it strictly keeps a stray value from reaching the
 * derivation, where it would filter to nothing and look like an empty list.
 */
export function readSessionFilter(value: unknown): SessionFilter | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const text = record["text"];
  const kind = record["kind"];
  if (typeof text !== "string") return undefined;
  if (kind !== "any" && kind !== "run" && kind !== "fork" && kind !== "chat") return undefined;
  const range = record["startDateRange"];
  if (range === undefined) return { text, kind };
  if (typeof range !== "object" || range === null) return undefined;
  const { firstDay, lastDay } = range as Record<string, unknown>;
  if (typeof firstDay !== "string" || typeof lastDay !== "string") return undefined;
  return { text, kind, startDateRange: { firstDay, lastDay } };
}

function sameSessionFilter(left: SessionFilter, right: SessionFilter): boolean {
  return left.text === right.text
    && left.kind === right.kind
    && left.startDateRange?.firstDay === right.startDateRange?.firstDay
    && left.startDateRange?.lastDay === right.startDateRange?.lastDay;
}

/**
 * Records how this device lists one session.
 *
 * The entry is written under the host's execution identity, so a rename lands on
 * the same session it is a rename of. Writing `archived: false` keeps an entry
 * rather than dropping it when the user also named it: dropping the row would
 * lose the name the user gave the session, and the default list would then show
 * the unnamed form of a session they had named.
 */
function archiveSession(
  snapshot: WorkspaceSnapshot,
  intent: Extract<ViewIntent, { kind: "session_archive" }>,
  context: IntentContext,
): IntentResult {
  const { hostId, executionId } = intent.sessionKey;
  if (hostId.length === 0 || executionId.length === 0) return { snapshot, unsupported: "session_archive" };

  const entries = snapshot.sessionArchive ?? [];
  const previous = entries.find((entry) => entry.hostId === hostId && entry.executionId === executionId);
  const displayName = intent.displayName ?? previous?.displayName;
  // The row a caller asked for is already the row recorded: archiving twice is
  // one archive, and the journal holds no second operation for it.
  if (previous?.archived === intent.archived && previous.displayName === displayName) return { snapshot };

  const entry: SessionArchiveEntry = {
    hostId, executionId, archived: intent.archived,
    ...(displayName === undefined ? {} : { displayName }),
  };
  const sessionArchive = previous === undefined
    ? [...entries, entry]
    : entries.map((candidate) => candidate === previous ? entry : candidate);
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, sessionArchive },
    operation: { ...operation(context, "session_archive"), hostId },
  };
}

function viewHistory(snapshot: WorkspaceSnapshot, viewId: string): ViewNavigation {
  return snapshot.navigation?.find((entry) => entry.viewId === viewId) ?? { viewId, back: [], forward: [] };
}

function replaceView(
  snapshot: WorkspaceSnapshot, descriptor: ViewDescriptor, history: ViewNavigation, context: IntentContext,
): IntentResult {
  const views = snapshot.views.map((view) => view.viewId === descriptor.viewId ? descriptor : view);
  const navigation = [...(snapshot.navigation ?? []).filter((entry) => entry.viewId !== descriptor.viewId), history];
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, views, navigation },
    operation: operation(context, "navigate", descriptor.viewId),
  };
}

function navigateView(
  snapshot: WorkspaceSnapshot, intent: Extract<ViewIntent, { kind: "navigate" }>, context: IntentContext,
): IntentResult {
  const current = snapshot.views.find((view) => view.viewId === intent.viewId);
  if (current === undefined) throw new Error("unknown_page");
  const history = viewHistory(snapshot, current.viewId);
  const destination = history[intent.direction].at(-1);
  if (destination === undefined) return { snapshot };
  const opposite = intent.direction === "back" ? "forward" : "back";
  return replaceView(snapshot, destination, {
    ...history,
    [intent.direction]: history[intent.direction].slice(0, -1),
    [opposite]: [...history[opposite], current],
  }, context);
}

function closePage(snapshot: WorkspaceSnapshot, viewId: string, context: IntentContext): IntentResult {
  const view = snapshot.views.find((candidate) => candidate.viewId === viewId);
  if (view === undefined) throw new Error("unknown_page");

  const remaining = snapshot.views.filter((candidate) => candidate.viewId !== viewId);
  const windows = snapshot.windows.map((window) => {
    const root = removeFromLayout(window.root, viewId);
    if (root === undefined) return window;
    return { ...window, root, focusedGroupId: groupIdOf(root, window.focusedGroupId) };
  });

  if (remaining.length === 0) {
    // An empty window is a valid arrangement, so closing the last view leaves
    // the window empty rather than substituting a view the user did not open.
    // The closed view is retained, so it can be restored like any other.
    const empty: TabsNode = { kind: "tabs", id: "group-1", viewIds: [] };
    return {
      snapshot: {
        ...snapshot,
        revision: snapshot.revision + 1,
        views: [],
        windows: [{ windowId: "window-1", root: empty, focusedGroupId: empty.id }],
        closedViews: [...snapshot.closedViews, view],
      },
      operation: operation(context, "page_close", viewId),
    };
  }

  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      views: remaining,
      windows,
      closedViews: [...snapshot.closedViews, view],
    },
    operation: operation(context, "page_close", viewId),
  };
}

/**
 * Re-points one view at the resource it now shows.
 *
 * The target is replaced and the view keeps its identity, placement and reading
 * state, so a restored layout does not lose what a reader had open. The
 * operation names the view, and the target is the caller's decision about which
 * resource the same view now reads.
 */
function retargetView(
  snapshot: WorkspaceSnapshot,
  intent: Extract<ViewIntent, { kind: "retarget" }>,
  context: IntentContext,
): IntentResult {
  if (!snapshot.views.some((view) => view.viewId === intent.viewId)) throw new Error("unknown_page");

  // The target is replaced, not merged: a reference from the replaced resource
  // names a revision and an anchor that the new resource does not have, and
  // keeping them would point a reader into content that is not there.
  const views = snapshot.views.map((view) => view.viewId === intent.viewId
    ? { ...view, target: { recordRef: intent.recordRef } }
    : view);
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, views },
    operation: operation(context, "retarget", intent.viewId),
  };
}

function movePage(snapshot: WorkspaceSnapshot, intent: Extract<ViewIntent, { kind: "move" }>, context: IntentContext): IntentResult {
  if (!snapshot.views.some((view) => view.viewId === intent.viewId)) throw new Error("unknown_page");
  const source = snapshot.windows.find((window) => groupsOf(window.root).some((group) => group.viewIds.includes(intent.viewId)));
  if (source === undefined) throw new Error("unplaced_page");
  const destination = findGroup(source.root, intent.destinationId);
  if (destination === undefined) {
    if (snapshot.windows.some((window) => findGroup(window.root, intent.destinationId) !== undefined)) {
      return { snapshot, unsupported: "window_transfer" };
    }
    throw new Error("unknown_group");
  }

  const withoutPage = destination.viewIds.includes(intent.viewId)
    ? replaceNode(source.root, destination.id, {
      ...destination, viewIds: destination.viewIds.filter((id) => id !== intent.viewId),
    })
    : removeFromLayout(source.root, intent.viewId);
  if (withoutPage === undefined) throw new Error("unknown_group");
  const root = insertIntoGroup(withoutPage, destination.id, intent.viewId, intent.index);
  const windows = snapshot.windows.map((window) => window === source
    ? { ...window, root, focusedGroupId: destination.id }
    : window);

  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, windows },
    operation: operation(context, "page_move", intent.viewId),
  };
}

function restoreClosed(snapshot: WorkspaceSnapshot, context: IntentContext): IntentResult {
  const view = snapshot.closedViews.at(-1);
  if (view === undefined) return { snapshot, unsupported: "no_closed_page" };

  const views = [...snapshot.views, view];
  const windows = addToFocusedGroup(snapshot.windows, view.viewId);
  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      views,
      windows,
      closedViews: snapshot.closedViews.slice(0, -1),
    },
    operation: operation(context, "page_open", view.viewId),
  };
}

/**
 * Records a submission the host has accepted but not yet settled.
 *
 * The reference goes into the snapshot rather than into a map beside it, because
 * the snapshot is the structure a device profile persists. This build has no
 * local persistence yet, so the reference lives as long as the page does; what
 * this function establishes is that the retained fact is in the structure that
 * gets stored, not in one beside it.
 *
 * Recording it twice is recording one action twice: reconciliation reads the same
 * identity again, so the second reference is the same one and is dropped rather
 * than kept beside it.
 */
function recordRequest(
  snapshot: WorkspaceSnapshot,
  hostId: string,
  requestId: string,
  context: IntentContext,
): IntentResult {
  const held = snapshot.pendingRequestRefs.some((ref) => sameRequest(ref, { hostId, requestId }));
  const pendingRequestRefs = held
    ? snapshot.pendingRequestRefs
    : [...snapshot.pendingRequestRefs, { hostId, requestId }];
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, pendingRequestRefs },
    operation: { ...operation(context, "request_submitted"), hostId, requestId },
  };
}

/**
 * Drops the reference the host has answered.
 *
 * The reference is cleared by the pair that identifies it. Clearing by request
 * id alone would let one host's outcome drop another host's request that happens
 * to share the id; clearing it any earlier would present an outstanding action as
 * settled, and any later would leave the reader reconciling something finished.
 */
function settleRequest(
  snapshot: WorkspaceSnapshot,
  hostId: string,
  requestId: string,
  context: IntentContext,
): IntentResult {
  const pendingRequestRefs = snapshot.pendingRequestRefs
    .filter((ref) => !sameRequest(ref, { hostId, requestId }));
  if (pendingRequestRefs.length === snapshot.pendingRequestRefs.length) {
    return { snapshot, unsupported: "unknown_request" };
  }
  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, pendingRequestRefs },
    // A settlement is named for itself. Journalling it as a submission would
    // make replaying the journal present the host's answer as a new action.
    operation: { ...operation(context, "request_settled"), hostId, requestId },
  };
}

function resize(snapshot: WorkspaceSnapshot, intent: LayoutIntent, context: IntentContext): IntentResult {
  const windows = snapshot.windows.map((window) => {
    const node = findNode(window.root, intent.groupId);
    if (node === undefined || node.kind !== "split") return window;
    const ratio = clampRatio(intent.ratio);
    return { ...window, root: replaceNode(window.root, node.id, { ...node, ratio }) };
  });
  const changed = windows.some((window, index) => window !== snapshot.windows[index]);
  if (!changed) throw new Error("unknown_group");

  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, windows },
    operation: operation(context, "layout_change"),
  };
}

function operation(context: IntentContext, kind: WorkspaceOperationKind, viewId?: string): WorkspaceOperation {
  return { operationId: context.operationId, at: context.at, kind, ...(viewId === undefined ? {} : { viewId }) };
}

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_RATIO;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

function sameTarget(view: ViewDescriptor, candidate: Omit<ViewDescriptor, "viewId">): boolean {
  return view.hostId === candidate.hostId
    && view.kind === candidate.kind
    && view.target.recordRef === candidate.target.recordRef
    && view.target.revision === candidate.target.revision
    && view.target.anchor === candidate.target.anchor;
}

function uniquePageId(snapshot: WorkspaceSnapshot, requested: string): string {
  const taken = new Set([...snapshot.views, ...snapshot.closedViews].map((view) => view.viewId));
  if (!taken.has(requested)) return requested;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${requested}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function activeWindow(snapshot: WorkspaceSnapshot): WindowLayout {
  const window = snapshot.windows[0];
  if (window === undefined) throw new Error("no_window");
  return window;
}

/**
 * Shows an existing view without changing where it sits.
 *
 * The saved layout is untouched: only the region's active view changes, so a
 * user switching tabs does not find their arrangement reordered afterwards.
 */
/**
 * Shows an existing view without changing where it sits.
 *
 * The saved layout is untouched: only the region's active view changes, so a
 * user switching tabs does not find their arrangement reordered afterwards.
 */
function activatePage(snapshot: WorkspaceSnapshot, viewId: string, context: IntentContext): IntentResult {
  if (!snapshot.views.some((view) => view.viewId === viewId)) throw new Error("unknown_page");
  return {
    snapshot: activate(snapshot, viewId),
    operation: operation(context, "selection_change", viewId),
  };
}

/** The arrangement with `viewId` showing in its region; the caller records why. */
function activate(snapshot: WorkspaceSnapshot, viewId: string): WorkspaceSnapshot {
  const windows = snapshot.windows.map((window) => {
    const group = groupsOf(window.root).find((candidate) => candidate.viewIds.includes(viewId));
    if (group === undefined) return window;
    const root = replaceNode(window.root, group.id, { ...group, activeViewId: viewId });
    return { ...window, root, focusedGroupId: group.id };
  });
  return { ...snapshot, revision: snapshot.revision + 1, windows };
}

function addToFocusedGroup(windows: WindowLayout[], viewId: string): WindowLayout[] {
  return windows.map((window, index) => {
    if (index !== 0) return window;
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const root = replaceNode(window.root, group.id, {
      ...group, viewIds: [...group.viewIds, viewId], activeViewId: viewId,
    });
    return { ...window, root, focusedGroupId: group.id };
  });
}

function splitFocusedGroup(windows: WindowLayout[], viewId: string, placement: OpenPlacement): WindowLayout[] {
  const axis = placement === "split-up" || placement === "split-down" ? "vertical" : "horizontal";
  const before = placement === "split-left" || placement === "split-up";
  return windows.map((window, index) => {
    if (index !== 0) return window;
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const created: TabsNode = { kind: "tabs", id: nextGroupId(window.root), viewIds: [viewId], activeViewId: viewId };
    const split: SplitNode = {
      kind: "split", id: nextSplitId(window.root), axis, ratio: DEFAULT_RATIO,
      first: before ? created : group,
      second: before ? group : created,
    };
    return { ...window, root: replaceNode(window.root, group.id, split), focusedGroupId: created.id };
  });
}

function removeFromLayout(node: LayoutNode, viewId: string): LayoutNode | undefined {
  if (node.kind === "tabs") {
    // A region that never held this view is not a collapsed branch. The default
    // composition keeps an empty column for documents and results, and returning
    // `undefined` here would silently drop it the first time any other view
    // closed — the reader would lose a region they never touched.
    if (node.viewIds.length === 0) return node;
    const viewIds = node.viewIds.filter((candidate) => candidate !== viewId);
    if (viewIds.length === 0) return undefined;
    const activeViewId = node.activeViewId === viewId ? viewIds[0] : node.activeViewId;
    return { ...node, viewIds, ...(activeViewId === undefined ? {} : { activeViewId }) };
  }
  const first = removeFromLayout(node.first, viewId);
  const second = removeFromLayout(node.second, viewId);
  if (first === undefined) return second;
  if (second === undefined) return first;
  return { ...node, first, second };
}

function insertIntoGroup(node: LayoutNode, groupId: string, viewId: string, index: number): LayoutNode {
  if (node.kind === "tabs") {
    if (node.id !== groupId) return node;
    const viewIds = [...node.viewIds];
    const at = Math.min(Math.max(0, Math.trunc(index)), viewIds.length);
    viewIds.splice(at, 0, viewId);
    return { ...node, viewIds, activeViewId: viewId };
  }
  return { ...node, first: insertIntoGroup(node.first, groupId, viewId, index), second: insertIntoGroup(node.second, groupId, viewId, index) };
}

function replaceNode(node: LayoutNode, id: string, replacement: LayoutNode): LayoutNode {
  if (node.id === id) return replacement;
  if (node.kind === "tabs") return node;
  return { ...node, first: replaceNode(node.first, id, replacement), second: replaceNode(node.second, id, replacement) };
}

function findNode(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.id === id) return node;
  if (node.kind === "tabs") return undefined;
  return findNode(node.first, id) ?? findNode(node.second, id);
}

function findGroup(node: LayoutNode, id: string): TabsNode | undefined {
  const found = findNode(node, id);
  return found?.kind === "tabs" ? found : undefined;
}

function firstGroup(node: LayoutNode): TabsNode {
  return node.kind === "tabs" ? node : firstGroup(node.first);
}

function groupsOf(node: LayoutNode): TabsNode[] {
  return node.kind === "tabs" ? [node] : [...groupsOf(node.first), ...groupsOf(node.second)];
}

function groupIdOf(node: LayoutNode, preferred: string): string {
  return findGroup(node, preferred) === undefined ? firstGroup(node).id : preferred;
}

/**
 * Allocates an identifier no node in the layout already uses.
 *
 * Counting the nodes and adding one collides after a close: closing the second
 * of three groups leaves two, and the next allocation reuses the third's id,
 * which corrupts the saved layout. The allocator therefore skips taken ids
 * rather than assuming the count is the next free number.
 */
function nextId(prefix: string, taken: ReadonlySet<string>): string {
  for (let suffix = taken.size + 1; ; suffix += 1) {
    const candidate = `${prefix}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function nextGroupId(node: LayoutNode): string {
  return nextId("group", new Set(groupsOf(node).map((group) => group.id)));
}

function nextSplitId(node: LayoutNode): string {
  const taken = new Set<string>([DEFAULT_DOCUMENTS_SPLIT_ID]);
  const walk = (candidate: LayoutNode): void => {
    if (candidate.kind === "split") {
      taken.add(candidate.id);
      walk(candidate.first);
      walk(candidate.second);
    }
  };
  walk(node);
  return nextId("split", taken);
}
