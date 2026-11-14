/**
 * Derives the workspace view model from a projection state.
 *
 * `deriveViewModel` is pure and synchronous: the same `ProjectionState` yields
 * the same view model, with no I/O and no clock read. Rows are ordered by native
 * entry position, then stable entry identity. A child execution's rows nest
 * under its parent relation rather than forming a second list.
 *
 * This module is the only thing the render layer may import from `app/link/`.
 */

import type { ExecutionRole, ExecutionState, ProjectionState } from "./projection-store.js";
import type { LayoutNode, ViewDescriptor, WorkspaceSnapshot } from "./workspace.js";

export interface TrajectoryRow {
  entryRef: string;
  kind: "message" | "tool_call" | "tool_result" | "control";
  depth: number;
  label: string;
  body: string;
  streaming: boolean;
}

/** One turn of the session surface; child executions are not turns. */
export interface SessionTurn {
  entryRef: string;
  role: "user" | "assistant" | "tool";
  label: string;
  body: string;
  streaming: boolean;
}

/** What the workspace is showing, not how it is rendered. */
export interface MainDisplay {
  kind: "progress" | "report" | "document" | "result" | "empty";
  recordRef?: string;
  revision?: string;
  title?: string;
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
  /** The session surface: conversation turns and tool activity. */
  session: SessionTurn[];
  /** The main display: the current artifact or progress. */
  mainDisplay: MainDisplay;
  /** Whether the trajectory modal can be opened for the selected execution. */
  trajectoryAvailable: boolean;
  checkpoints: { id: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean };
  /** The view arrangement, already resolved to what a region renders. */
  layout: LayoutViewModel;
  /** The view the focused region is showing, when it has one. */
  activeView?: ViewViewModel;
}

export interface ViewViewModel {
  viewId: string;
  kind: ViewDescriptor["kind"];
  title: string;
  /** A view whose target could not be resolved stays visible as unavailable. */
  unavailable?: string;
}

export type LayoutViewModel =
  | { kind: "tabs"; id: string; views: ViewViewModel[]; activeViewId?: string; focused: boolean }
  | { kind: "split"; id: string; axis: "horizontal" | "vertical"; ratio: number; first: LayoutViewModel; second: LayoutViewModel };

const VIEW_TITLES: Record<ViewDescriptor["kind"], string> = {
  home: "Home", run: "Run", fork: "Conversation", probe: "Probe", memory: "Memory",
  search: "Search", toolset: "Tools", storage: "Storage", configuration: "Configuration",
  presentation: "Report", editor: "Editor",
};

const TERMINAL: ReadonlySet<ExecutionState> = new Set(["stopped", "completed", "failed", "interrupted"]);

/**
 * Inputs the projection does not hold.
 *
 * Record bodies and the view's own selection are not projection facts: a body is
 * read at a concrete revision, and a selection belongs to the view. Passing them
 * in keeps this function pure and keeps the projection from pretending to know
 * content it never read.
 */
export interface ViewInputs {
  /** Confirmed bodies by entry reference; an absent entry is unread, not empty. */
  bodies?: ReadonlyMap<string, string>;
  /** The execution the view selected; an unknown identity falls back to main. */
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

  const requested = inputs.selectedExecutionId === undefined
    ? undefined
    : executions.find((execution) => execution.id === inputs.selectedExecutionId);
  const selected = requested ?? main ?? executions[0];

  // The session surface carries the selected execution's own turns. A child
  // execution's entries are structure, not conversation, so they stay out of the
  // session and are reached through the trajectory modal instead.
  const session: SessionTurn[] = entries
    .filter((entry) => entry.sessionId === selected?.id)
    .map((entry) => {
      const streaming = [...state.deltas.keys()].some((key) => key.startsWith(`${entry.sessionId}:`));
      return {
        entryRef: entry.entryRef,
        role: entry.kind === "message" ? "assistant" : entry.kind === "tool_call" || entry.kind === "tool_result" ? "tool" : "user",
        label: entry.kind,
        body: inputs.bodies?.get(entry.entryRef) ?? "",
        streaming,
      };
    });

  // The main display names what the workspace shows. A report entry becomes the
  // display; otherwise the workspace is showing progress, or nothing yet.
  const reportEntry = entries.find((entry) => entry.kind === "control" && entry.entryRef.includes("report"));
  const mainDisplay: MainDisplay = reportEntry === undefined
    ? session.length === 0
      ? { kind: "empty" }
      : { kind: "progress" }
    : { kind: "report", recordRef: reportEntry.entryRef };

  const trajectoryAvailable = selected !== undefined && entries.some((entry) => entry.sessionId !== selected.id);

  const checkpoints = [...state.checkpoints.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((checkpoint) => ({ id: checkpoint.id, resumable: checkpoint.resumable }));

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
    session,
    mainDisplay,
    trajectoryAvailable,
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
 * A view whose descriptor is missing stays visible as unavailable: dropping it
 * would silently change the layout the user saved.
 */
function layoutOf(workspace: WorkspaceSnapshot | undefined): { layout: LayoutViewModel; activeView?: ViewViewModel } {
  if (workspace === undefined) {
    const home: ViewViewModel = { viewId: "view-home", kind: "home", title: VIEW_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", views: [home], activeViewId: home.viewId, focused: true }, activeView: home };
  }
  const window = workspace.windows[0];
  if (window === undefined) {
    const home: ViewViewModel = { viewId: "view-home", kind: "home", title: VIEW_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", views: [home], activeViewId: home.viewId, focused: true }, activeView: home };
  }
  const byId = new Map(workspace.views.map((view) => [view.viewId, view]));
  const resolve = (node: LayoutNode): LayoutViewModel => {
    if (node.kind === "split") {
      return { kind: "split", id: node.id, axis: node.axis, ratio: node.ratio, first: resolve(node.first), second: resolve(node.second) };
    }
    const views = node.viewIds.map((viewId): ViewViewModel => {
      const view = byId.get(viewId);
      if (view === undefined) return { viewId, kind: "home", title: "Unavailable", unavailable: "unknown_view" };
      return { viewId, kind: view.kind, title: VIEW_TITLES[view.kind] };
    });
    return {
      kind: "tabs", id: node.id, views,
      ...(node.activeViewId === undefined ? {} : { activeViewId: node.activeViewId }),
      focused: node.id === window.focusedGroupId,
    };
  };
  const layout = resolve(window.root);
  const focused = findFocused(layout);
  const activeView = focused?.views.find((view) => view.viewId === focused.activeViewId) ?? focused?.views[0];
  return { layout, ...(activeView === undefined ? {} : { activeView }) };
}

function findFocused(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }> | undefined {
  if (layout.kind === "tabs") return layout.focused ? layout : undefined;
  return findFocused(layout.first) ?? findFocused(layout.second);
}
