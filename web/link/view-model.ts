/**
 * Derives the workspace view model from a projection state.
 *
 * `deriveViewModel` is pure and synchronous: the same `ProjectionState` yields
 * the same view model, with no I/O and no clock read. Rows are ordered by native
 * entry position, then stable entry identity. A child execution's rows nest
 * under its parent relation rather than forming a second list.
 *
 * This module is the only thing the render layer may import from `web/link/`.
 */

import type { ExecutionRole, ExecutionState, ProjectionState } from "./projection-store.js";
import type { LayoutNode, PageDescriptor, WorkspaceSnapshot } from "./workspace.js";

export interface TrajectoryRow {
  entryRef: string;
  kind: "message" | "tool_call" | "tool_result" | "control";
  depth: number;
  label: string;
  body: string;
  streaming: boolean;
}

export interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  executions: {
    id: string;
    role: ExecutionRole;
    state: ExecutionState;
    selected: boolean;
    stopReason?: string;
  }[];
  trajectory: TrajectoryRow[];
  checkpoints: { id: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean };
  /** The page arrangement, already resolved to what a region renders. */
  layout: LayoutViewModel;
  /** The page the focused region is showing, when it has one. */
  activePage?: PageViewModel;
}

export interface PageViewModel {
  pageId: string;
  kind: PageDescriptor["kind"];
  title: string;
  /** A page whose target could not be resolved stays visible as unavailable. */
  unavailable?: string;
}

export type LayoutViewModel =
  | { kind: "tabs"; id: string; pages: PageViewModel[]; activePageId?: string; focused: boolean }
  | { kind: "split"; id: string; axis: "horizontal" | "vertical"; ratio: number; first: LayoutViewModel; second: LayoutViewModel };

const PAGE_TITLES: Record<PageDescriptor["kind"], string> = {
  home: "Home", run: "Run", fork: "Conversation", probe: "Probe", memory: "Memory",
  search: "Search", toolset: "Tools", storage: "Storage", configuration: "Configuration",
  presentation: "Report", editor: "Editor",
};

const TERMINAL: ReadonlySet<ExecutionState> = new Set(["stopped", "completed", "failed", "interrupted"]);

/**
 * Inputs the projection does not hold.
 *
 * Record bodies and the page's own selection are not projection facts: a body is
 * read at a concrete revision, and a selection belongs to the page. Passing them
 * in keeps this function pure and keeps the projection from pretending to know
 * content it never read.
 */
export interface ViewInputs {
  /** Confirmed bodies by entry reference; an absent entry is unread, not empty. */
  bodies?: ReadonlyMap<string, string>;
  /** The execution the page selected; an unknown identity falls back to main. */
  selectedExecutionId?: string;
  /** The saved arrangement; without it the shell renders a single home region. */
  workspace?: WorkspaceSnapshot;
}

/**
 * Derives the view model.
 *
 * `controls` reports availability only; it never constructs an action payload.
 */
export function deriveViewModel(state: ProjectionState, inputs: ViewInputs = {}): WorkspaceViewModel {
  const executions = [...state.executions.values()].sort((left, right) => left.id.localeCompare(right.id));
  const main = executions.find((execution) => execution.role === "main");

  const entries = [...state.entries.values()].sort((left, right) => {
    if (left.position !== right.position) return left.position - right.position;
    return left.entryRef.localeCompare(right.entryRef);
  });

  const depthOf = (executionId: string): number => {
    let depth = 0;
    let current = state.executions.get(executionId);
    while (current?.parentId !== undefined) {
      depth += 1;
      current = state.executions.get(current.parentId);
    }
    return depth;
  };

  const trajectory: TrajectoryRow[] = entries.map((entry) => {
    const owner = [...state.executions.values()].find((execution) => execution.id === entry.sessionId);
    const streaming = [...state.deltas.keys()].some((key) => key.startsWith(`${owner?.id ?? entry.sessionId}:`));
    return {
      entryRef: entry.entryRef,
      kind: entry.kind,
      depth: owner === undefined ? 0 : depthOf(owner.id),
      label: entry.kind,
      body: inputs.bodies?.get(entry.entryRef) ?? "",
      streaming,
    };
  });

  const checkpoints = [...state.checkpoints.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((checkpoint) => ({ id: checkpoint.id, resumable: checkpoint.resumable }));

  const requested = inputs.selectedExecutionId === undefined
    ? undefined
    : executions.find((execution) => execution.id === inputs.selectedExecutionId);
  const selected = requested ?? main ?? executions[0];
  // Offline means the last confirmed position is all we have: mutating controls
  // are disabled, and the execution state is not implied to have changed.
  const online = state.connection === "live";
  const canControl = online && selected !== undefined && !TERMINAL.has(selected.state);

  return {
    connection: { state: state.connection, lastConfirmedRevision: state.confirmedRevision },
    executions: executions.map((execution) => ({
      id: execution.id,
      role: execution.role,
      state: execution.state,
      selected: execution.id === selected?.id,
      ...(execution.stopReason === undefined ? {} : { stopReason: execution.stopReason }),
    })),
    trajectory,
    checkpoints,
    controls: {
      stop: canControl,
      resume: checkpoints.some((checkpoint) => checkpoint.resumable),
      fork: checkpoints.some((checkpoint) => checkpoint.resumable),
    },
    ...layoutOf(inputs.workspace),
  };
}

/**
 * Resolves the saved arrangement into what a region renders.
 *
 * A page whose descriptor is missing stays visible as unavailable: dropping it
 * would silently change the layout the user saved.
 */
function layoutOf(workspace: WorkspaceSnapshot | undefined): { layout: LayoutViewModel; activePage?: PageViewModel } {
  if (workspace === undefined) {
    const home: PageViewModel = { pageId: "page-home", kind: "home", title: PAGE_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", pages: [home], activePageId: home.pageId, focused: true }, activePage: home };
  }
  const window = workspace.windows[0];
  if (window === undefined) {
    const home: PageViewModel = { pageId: "page-home", kind: "home", title: PAGE_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", pages: [home], activePageId: home.pageId, focused: true }, activePage: home };
  }
  const byId = new Map(workspace.pages.map((page) => [page.pageId, page]));
  const resolve = (node: LayoutNode): LayoutViewModel => {
    if (node.kind === "split") {
      return { kind: "split", id: node.id, axis: node.axis, ratio: node.ratio, first: resolve(node.first), second: resolve(node.second) };
    }
    const pages = node.pageIds.map((pageId): PageViewModel => {
      const page = byId.get(pageId);
      if (page === undefined) return { pageId, kind: "home", title: "Unavailable", unavailable: "unknown_page" };
      return { pageId, kind: page.kind, title: PAGE_TITLES[page.kind] };
    });
    return {
      kind: "tabs", id: node.id, pages,
      ...(node.activePageId === undefined ? {} : { activePageId: node.activePageId }),
      focused: node.id === window.focusedGroupId,
    };
  };
  const layout = resolve(window.root);
  const focused = findFocused(layout);
  const activePage = focused?.pages.find((page) => page.pageId === focused.activePageId) ?? focused?.pages[0];
  return { layout, ...(activePage === undefined ? {} : { activePage }) };
}

function findFocused(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }> | undefined {
  if (layout.kind === "tabs") return layout.focused ? layout : undefined;
  return findFocused(layout.first) ?? findFocused(layout.second);
}
