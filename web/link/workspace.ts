/**
 * The workspace layout engine.
 *
 * This module is pure: it takes a snapshot and an intent and returns the next
 * snapshot plus the one meaningful operation that intent recorded. It performs
 * no I/O, reads no clock and never replays a business action — restoring a page
 * restores what the page was showing, not what it once did.
 *
 * Page identity is the unit of continuity. A duplicate view is a different page
 * identity with the same target, so its reading state is independent.
 */

export type PageKind =
  | "home" | "run" | "fork" | "probe" | "memory" | "search"
  | "toolset" | "storage" | "configuration" | "presentation" | "editor";

export interface PageTarget {
  recordRef?: string;
  revision?: string;
  anchor?: string;
}

export interface PageDescriptor {
  pageId: string;
  hostId: string | null;
  kind: PageKind;
  target: PageTarget;
  viewState: Record<string, unknown>;
  draftRef?: string;
}

export interface TabsNode {
  kind: "tabs";
  id: string;
  pageIds: string[];
  activePageId?: string;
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
}

export interface WorkspaceSnapshot {
  schemaVersion: number;
  revision: number;
  profileId: string;
  pages: PageDescriptor[];
  windows: WindowLayout[];
  /**
   * Closed pages, most recently closed last.
   *
   * The descriptors are retained rather than their ids: an id alone cannot
   * restore what the page was showing.
   */
  closedPages: PageDescriptor[];
  pendingRequestRefs: { hostId: string; requestId: string }[];
}

export type OpenPlacement = "current" | "tab" | "split-left" | "split-right" | "split-up" | "split-down" | "window";

export type PageIntent =
  | { kind: "open"; pageId: string; page: Omit<PageDescriptor, "pageId">; placement: OpenPlacement; duplicateView?: boolean }
  | { kind: "move"; pageId: string; destinationId: string; index: number }
  | { kind: "close"; pageId: string }
  | { kind: "restore_closed" }
  | { kind: "navigate"; pageId: string; direction: "back" | "forward" };

/** A layout intent changes arrangement, not which page is showing. */
export type LayoutIntent = { kind: "resize"; groupId: string; ratio: number };

export type WorkspaceIntent = PageIntent | LayoutIntent;

export type WorkspaceOperationKind =
  | "page_open" | "page_close" | "page_move" | "navigate"
  | "layout_change" | "filter_change" | "selection_change"
  | "draft_saved" | "request_submitted";

export interface WorkspaceOperation {
  operationId: string;
  at: string;
  kind: WorkspaceOperationKind;
  pageId?: string;
  subjectRef?: string;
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
const HOME_PAGE_ID = "page-home";

export function emptyWorkspace(profileId: string): WorkspaceSnapshot {
  const home: PageDescriptor = { pageId: HOME_PAGE_ID, hostId: null, kind: "home", target: {}, viewState: {} };
  const group: TabsNode = { kind: "tabs", id: "group-1", pageIds: [home.pageId], activePageId: home.pageId };
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    profileId,
    pages: [home],
    windows: [{ windowId: "window-1", root: group, focusedGroupId: group.id }],
    closedPages: [],
    pendingRequestRefs: [],
  };
}

export function openPage(snapshot: WorkspaceSnapshot, intent: Extract<PageIntent, { kind: "open" }>, context: IntentContext): IntentResult {
  if (intent.placement === "window") {
    // A second native window is a desktop capability; silently opening a tab
    // instead would misreport where the page went.
    return { snapshot, unsupported: "window_placement" };
  }

  const existing = intent.duplicateView === true
    ? undefined
    : snapshot.pages.find((page) => sameTarget(page, intent.page));

  if (existing !== undefined) {
    const activated = activate(snapshot, existing.pageId);
    return { snapshot: activated, operation: operation(context, "page_open", existing.pageId) };
  }

  const pageId = uniquePageId(snapshot, intent.pageId);
  const descriptor: PageDescriptor = { pageId, ...intent.page };

  if (intent.placement === "current") {
    const window = activeWindow(snapshot);
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const current = group.activePageId === undefined ? undefined : snapshot.pages.find((page) => page.pageId === group.activePageId);
    if (current !== undefined) {
      // Navigating the current tab keeps its identity and replaces what it shows.
      const pages = snapshot.pages.map((page) => page.pageId === current.pageId
        ? { ...page, kind: descriptor.kind, target: descriptor.target, viewState: descriptor.viewState }
        : page);
      return {
        snapshot: { ...snapshot, revision: snapshot.revision + 1, pages },
        operation: operation(context, "page_open", current.pageId),
      };
    }
  }

  const pages = [...snapshot.pages, descriptor];
  const windows = intent.placement === "tab" || intent.placement === "current"
    ? addToFocusedGroup(snapshot.windows, pageId)
    : splitFocusedGroup(snapshot.windows, pageId, intent.placement);

  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, pages, windows },
    operation: operation(context, "page_open", pageId),
  };
}

export function applyIntent(snapshot: WorkspaceSnapshot, intent: WorkspaceIntent, context: IntentContext): IntentResult {
  switch (intent.kind) {
    case "open":
      return openPage(snapshot, intent, context);
    case "close":
      return closePage(snapshot, intent.pageId, context);
    case "move":
      return movePage(snapshot, intent, context);
    case "restore_closed":
      return restoreClosed(snapshot, context);
    case "resize":
      return resize(snapshot, intent, context);
    case "navigate":
      // Per-page history is not modelled yet; reporting it keeps the gap visible
      // instead of pretending the navigation happened.
      return { snapshot, unsupported: "page_history" };
  }
}

function closePage(snapshot: WorkspaceSnapshot, pageId: string, context: IntentContext): IntentResult {
  const page = snapshot.pages.find((candidate) => candidate.pageId === pageId);
  if (page === undefined) throw new Error("unknown_page");

  const remaining = snapshot.pages.filter((candidate) => candidate.pageId !== pageId);
  const windows = snapshot.windows.map((window) => {
    const root = removeFromLayout(window.root, pageId);
    if (root === undefined) return window;
    return { ...window, root, focusedGroupId: groupIdOf(root, window.focusedGroupId) };
  });

  if (remaining.length === 0) {
    // Closing the last page leaves the home view rather than an empty window.
    const home: PageDescriptor = { pageId: HOME_PAGE_ID, hostId: null, kind: "home", target: {}, viewState: {} };
    const group: TabsNode = { kind: "tabs", id: "group-1", pageIds: [home.pageId], activePageId: home.pageId };
    return {
      snapshot: {
        ...snapshot,
        revision: snapshot.revision + 1,
        pages: [home],
        windows: [{ windowId: "window-1", root: group, focusedGroupId: group.id }],
      },
      operation: operation(context, "page_close", pageId),
    };
  }

  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      pages: remaining,
      windows,
      closedPages: [...snapshot.closedPages, page],
    },
    operation: operation(context, "page_close", pageId),
  };
}

function movePage(snapshot: WorkspaceSnapshot, intent: Extract<PageIntent, { kind: "move" }>, context: IntentContext): IntentResult {
  if (!snapshot.pages.some((page) => page.pageId === intent.pageId)) throw new Error("unknown_page");
  const destination = snapshot.windows.flatMap((window) => groupsOf(window.root)).find((group) => group.id === intent.destinationId);
  if (destination === undefined) throw new Error("unknown_group");

  const windows = snapshot.windows.map((window) => {
    const withoutPage = removeFromLayout(window.root, intent.pageId);
    if (withoutPage === undefined) return window;
    const root = insertIntoGroup(withoutPage, intent.destinationId, intent.pageId, intent.index);
    return { ...window, root, focusedGroupId: intent.destinationId };
  });

  return {
    snapshot: { ...snapshot, revision: snapshot.revision + 1, windows },
    operation: operation(context, "page_move", intent.pageId),
  };
}

function restoreClosed(snapshot: WorkspaceSnapshot, context: IntentContext): IntentResult {
  const page = snapshot.closedPages.at(-1);
  if (page === undefined) return { snapshot, unsupported: "no_closed_page" };

  const pages = [...snapshot.pages, page];
  const windows = addToFocusedGroup(snapshot.windows, page.pageId);
  return {
    snapshot: {
      ...snapshot,
      revision: snapshot.revision + 1,
      pages,
      windows,
      closedPages: snapshot.closedPages.slice(0, -1),
    },
    operation: operation(context, "page_open", page.pageId),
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

function operation(context: IntentContext, kind: WorkspaceOperationKind, pageId?: string): WorkspaceOperation {
  return { operationId: context.operationId, at: context.at, kind, ...(pageId === undefined ? {} : { pageId }) };
}

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_RATIO;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

function sameTarget(page: PageDescriptor, candidate: Omit<PageDescriptor, "pageId">): boolean {
  return page.hostId === candidate.hostId
    && page.kind === candidate.kind
    && page.target.recordRef === candidate.target.recordRef
    && page.target.revision === candidate.target.revision
    && page.target.anchor === candidate.target.anchor;
}

function uniquePageId(snapshot: WorkspaceSnapshot, requested: string): string {
  const taken = new Set(snapshot.pages.map((page) => page.pageId));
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

function activate(snapshot: WorkspaceSnapshot, pageId: string): WorkspaceSnapshot {
  const windows = snapshot.windows.map((window) => {
    const group = groupsOf(window.root).find((candidate) => candidate.pageIds.includes(pageId));
    if (group === undefined) return window;
    const root = replaceNode(window.root, group.id, { ...group, activePageId: pageId });
    return { ...window, root, focusedGroupId: group.id };
  });
  return { ...snapshot, revision: snapshot.revision + 1, windows };
}

function addToFocusedGroup(windows: WindowLayout[], pageId: string): WindowLayout[] {
  return windows.map((window, index) => {
    if (index !== 0) return window;
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const root = replaceNode(window.root, group.id, {
      ...group, pageIds: [...group.pageIds, pageId], activePageId: pageId,
    });
    return { ...window, root, focusedGroupId: group.id };
  });
}

function splitFocusedGroup(windows: WindowLayout[], pageId: string, placement: OpenPlacement): WindowLayout[] {
  const axis = placement === "split-up" || placement === "split-down" ? "vertical" : "horizontal";
  const before = placement === "split-left" || placement === "split-up";
  return windows.map((window, index) => {
    if (index !== 0) return window;
    const group = findGroup(window.root, window.focusedGroupId) ?? firstGroup(window.root);
    const created: TabsNode = { kind: "tabs", id: nextGroupId(window.root), pageIds: [pageId], activePageId: pageId };
    const split: SplitNode = {
      kind: "split", id: nextSplitId(window.root), axis, ratio: DEFAULT_RATIO,
      first: before ? created : group,
      second: before ? group : created,
    };
    return { ...window, root: replaceNode(window.root, group.id, split), focusedGroupId: created.id };
  });
}

function removeFromLayout(node: LayoutNode, pageId: string): LayoutNode | undefined {
  if (node.kind === "tabs") {
    const pageIds = node.pageIds.filter((candidate) => candidate !== pageId);
    if (pageIds.length === 0) return undefined;
    const activePageId = node.activePageId === pageId ? pageIds[0] : node.activePageId;
    return { ...node, pageIds, ...(activePageId === undefined ? {} : { activePageId }) };
  }
  const first = removeFromLayout(node.first, pageId);
  const second = removeFromLayout(node.second, pageId);
  if (first === undefined) return second;
  if (second === undefined) return first;
  return { ...node, first, second };
}

function insertIntoGroup(node: LayoutNode, groupId: string, pageId: string, index: number): LayoutNode {
  if (node.kind === "tabs") {
    if (node.id !== groupId) return node;
    const pageIds = [...node.pageIds];
    const at = Math.min(Math.max(0, Math.trunc(index)), pageIds.length);
    pageIds.splice(at, 0, pageId);
    return { ...node, pageIds, activePageId: pageId };
  }
  return { ...node, first: insertIntoGroup(node.first, groupId, pageId, index), second: insertIntoGroup(node.second, groupId, pageId, index) };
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

function nextGroupId(node: LayoutNode): string {
  return `group-${groupsOf(node).length + 1}`;
}

function nextSplitId(node: LayoutNode): string {
  let count = 0;
  const walk = (candidate: LayoutNode): void => {
    if (candidate.kind === "split") {
      count += 1;
      walk(candidate.first);
      walk(candidate.second);
    }
  };
  walk(node);
  return `split-${count + 1}`;
}
