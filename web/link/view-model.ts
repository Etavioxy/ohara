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
}

const TERMINAL: ReadonlySet<ExecutionState> = new Set(["stopped", "completed", "failed", "interrupted"]);

/**
 * Derives the view model.
 *
 * `controls` reports availability only; it never constructs an action payload.
 */
export function deriveViewModel(state: ProjectionState): WorkspaceViewModel {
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
      body: "",
      streaming,
    };
  });

  const checkpoints = [...state.checkpoints.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((checkpoint) => ({ id: checkpoint.id, resumable: checkpoint.resumable }));

  const selected = main ?? executions[0];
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
  };
}
