import { describe, expect, it } from "vitest";
import { emptyWorkspace, applyIntent, openView } from "../../../app/link/workspace.js";
import { deriveViewModel, foldedDocumentsGroup } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import { regionsOf } from "../../support/layout.js";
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
 * What collapses is checked where it happens — the browser lane resizes the
 * window and reads the result — because the saved tree keeps both columns by
 * design and a unit check of the derivation can only see that.
 */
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
    expect(regionsOf(workspace)).toHaveLength(2);
  });

  it("starts on the home view in the focused column and leaves the right column empty", () => {
    // The right column is "expanded on demand", so it starts with nothing in it.
    // An empty region is a valid arrangement, so this is not an error state.
    const workspace = emptyWorkspace("profile-1");
    const [middle, right] = regionsOf(workspace);

    expect(middle?.viewIds).toEqual(["view-home"]);
    expect(right?.viewIds).toEqual([]);
    expect(workspace.views.map((view) => view.kind)).toEqual(["home"]);
  });

  it("focuses the middle region, so the first view opened lands there", () => {
    // The middle column is the one showing the current execution, so a view
    // opened from the rail belongs there rather than in a column the reader did
    // not choose.
    const workspace = emptyWorkspace("profile-1");

    expect(workspace.windows[0]!.focusedGroupId).toBe(regionsOf(workspace)[0]?.id);
  });

  it("renders both regions, so the right one is reachable before a view opens", () => {
    const view = deriveViewModel(store().state(), viewInputs({ workspace: emptyWorkspace("profile-1") }));

    expect(view.layout.kind).toBe("split");
    const columns = view.layout.kind === "split" ? [view.layout.first, view.layout.second] : [];
    expect(columns.every((column) => column.kind === "tabs")).toBe(true);
    expect(view.layout).toMatchObject({ kind: "split", foldSecondOnNarrow: true });

    const workspace = emptyWorkspace("profile-1");
    const right = regionsOf(workspace)[1]!;
    const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-layout" };
    const moved = applyIntent(workspace, { kind: "move", viewId: "view-home", destinationId: right.id, index: 0 }, context).snapshot;
    const split = openView(moved, {
      kind: "open", viewId: "search", placement: "split-right",
      view: { kind: "search", hostId: "host-1", target: {}, viewState: {} },
    }, context).snapshot;
    const custom = deriveViewModel(store().state(), viewInputs({ workspace: split }));
    expect(custom.layout).not.toMatchObject({ foldSecondOnNarrow: true });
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

    expect(regionsOf(closed)).toHaveLength(2);
  });

  it("names the folded documents column only when it holds a tab", () => {
    // `docs/app-experience.md` §Shared shell: the Documents control appears when
    // the folded group contains tabs. An empty folded column has no destination,
    // so offering the switch would move the reader to a blank region.
    const empty = deriveViewModel(store().state(), viewInputs({ workspace: emptyWorkspace("profile-1") }));
    expect(empty.layout.kind).toBe("split");
    expect(foldedDocumentsGroup(empty.layout)).toBeUndefined();

    const right = regionsOf(emptyWorkspace("profile-1"))[1]!;
    const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-layout" };
    // Two views, so moving one into the folded column leaves the primary column
    // nonempty and the default split intact; moving the only tab would collapse
    // the empty branch, which is a different arrangement.
    const withRun = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", placement: "tab",
      view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
    }, context).snapshot;
    const moved = applyIntent(withRun, { kind: "move", viewId: "view-home", destinationId: right.id, index: 0 }, context).snapshot;
    const derived = deriveViewModel(store().state(), viewInputs({ workspace: moved }));
    // The moved home tab sits in the folded column, so the control has a target.
    expect(foldedDocumentsGroup(derived.layout)?.id).toBe(right.id);
  });

  it("does not treat a reader-created split as the documents column", () => {
    // A split the reader made is not the default composition's column: folding it
    // would hide a region they created and offer a switch that rewrites nothing.
    const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-split" };
    const split = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "search", placement: "split-down",
      view: { kind: "search", hostId: "host-1", target: {}, viewState: {} },
    }, context).snapshot;
    const derived = deriveViewModel(store().state(), viewInputs({ workspace: split }));

    expect(derived.layout.kind).toBe("split");
    expect(foldedDocumentsGroup(derived.layout)).toBeUndefined();
  });
});
