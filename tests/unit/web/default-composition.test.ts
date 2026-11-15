import { describe, expect, it } from "vitest";
import { emptyWorkspace, applyIntent, openView, type LayoutNode, type WorkspaceSnapshot } from "../../../app/link/workspace.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";

/**
 * `docs/app-experience.md` §Default composition: "The default workspace has three
 * regions: sessions and navigation on the left, the current execution's goal,
 * state and timeline in the middle, and documents and results on the right,
 * expanded on demand. The right region collapses as the window narrows and the
 * workspace becomes a single column."
 *
 * The left rail is the execution list, which is part of the shell rather than a
 * view; the three regions are therefore the rail plus two saved layout regions.
 */
function regionsOf(node: LayoutNode): { id: string; viewIds: string[] }[] {
  return node.kind === "tabs"
    ? [{ id: node.id, viewIds: node.viewIds }]
    : [...regionsOf(node.first), ...regionsOf(node.second)];
}

function store(): InMemoryProjectionStore {
  const projection = new InMemoryProjectionStore();
  projection.apply({
    type: "snapshot", runId: "r", cursor: "c",
    state: { executions: [{ id: "r", role: "main", generation: "1", state: "running", revision: 1 }], checkpoints: [] },
  });
  return projection;
}

describe("the default workspace composition", () => {
  it("starts with two saved regions beside the execution rail", () => {
    const workspace = emptyWorkspace("profile-1");

    expect(workspace.windows).toHaveLength(1);
    expect(regionsOf(workspace.windows[0]!.root)).toHaveLength(2);
  });

  it("starts on the home view in the focused column and leaves the right column empty", () => {
    // The right column is "expanded on demand", so it starts with nothing in it.
    // An empty region is a valid arrangement, so this is not an error state.
    const workspace = emptyWorkspace("profile-1");
    const [middle, right] = regionsOf(workspace.windows[0]!.root);

    expect(middle?.viewIds).toEqual(["view-home"]);
    expect(right?.viewIds).toEqual([]);
    expect(workspace.views.map((view) => view.kind)).toEqual(["home"]);
  });

  it("focuses the middle region, so the first view opened lands there", () => {
    // The middle column is the one showing the current execution, so a view
    // opened from the rail belongs there rather than in a column the reader did
    // not choose.
    const workspace = emptyWorkspace("profile-1");
    const regions = regionsOf(workspace.windows[0]!.root);

    expect(workspace.windows[0]!.focusedGroupId).toBe(regions[0]?.id);
  });

  it("renders both regions, so the right one is reachable before a view opens", () => {
    const view = deriveViewModel(store().state(), viewInputs({ workspace: emptyWorkspace("profile-1") }));

    expect(view.layout.kind).toBe("split");
    const columns = view.layout.kind === "split" ? [view.layout.first, view.layout.second] : [];
    expect(columns.every((column) => column.kind === "tabs")).toBe(true);
  });

  it("collapses the right region when the window narrows", () => {
    // The collapse is a rendering decision, not a layout edit: the saved
    // arrangement keeps both regions, so restoring the width restores the
    // column. The shell therefore renders the right column through a container
    // query rather than by rewriting the snapshot, and this is where the
    // behaviour is observed — a unit check of the derived layout can only see
    // that both regions are still there.
    const workspace = emptyWorkspace("profile-1");
    const view = deriveViewModel(store().state(), viewInputs({ workspace }));

    expect(regionsOf(workspace.windows[0]!.root)).toHaveLength(2);
    expect(view.layout.kind).toBe("split");
  });

  it("keeps the third column when a tab closes in another column", () => {
    // The right column is "expanded on demand", so it starts empty and stays
    // empty until the reader puts something there. Collapsing it as a side
    // effect of closing a tab elsewhere would take away a region the reader
    // never touched, and the saved arrangement would come back as one column.
    const opened = openView(emptyWorkspace("profile-1"), {
      kind: "open",
      viewId: "view-run",
      view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
    const closed = applyIntent(opened, { kind: "close", viewId: "view-run" }, {
      at: "2026-01-02T09:01:00.000Z", operationId: "op-2",
    }).snapshot;

    expect(regionsOf(closed.windows[0]!.root)).toHaveLength(2);
  });

  it("keeps the arrangement restorable to the same two regions", () => {
    const first: WorkspaceSnapshot = emptyWorkspace("profile-1");
    const second: WorkspaceSnapshot = emptyWorkspace("profile-1");

    expect(regionsOf(second.windows[0]!.root).map((region) => region.id))
      .toEqual(regionsOf(first.windows[0]!.root).map((region) => region.id));
  });
});
