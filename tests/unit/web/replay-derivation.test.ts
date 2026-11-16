import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore, type ProjectionState } from "../../../app/link/projection-store.js";
import { deriveViewModel, type ViewInputs } from "../../../app/link/view-model.js";
import { emptyWorkspace, openView, applyIntent } from "../../../app/link/workspace.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

/**
 * `app/spec.md` §Data link: "Derive the view model as a pure function of
 * projection state, so equal state yields equal output and a recorded frame
 * sequence replays to the same view."
 *
 * The two halves are different claims. Purity is about the function; replay is
 * about the frames. A check that replayed a sequence into the store and compared
 * only `connection` (which is what the store's own tests do) would pass for a
 * derivation that read a clock, a random id or the wall time on the way through.
 */
function recorded(): ServerFrame[] {
  return [
    { type: "connection", state: "live" },
    {
      type: "snapshot",
      runId: "run-1",
      cursor: "cursor-1",
      state: {
        executions: [
          { id: "main-1", role: "main", generation: "1", state: "running", revision: 3 },
          { id: "child-1", role: "child", parentId: "main-1", generation: "1", state: "waiting", revision: 1 },
        ],
        checkpoints: [{ id: "checkpoint-1", executionId: "main-1", resumable: true, positionRef: "c1" }],
        activeEntryRefs: [],
      },
    },
    {
      type: "event",
      runId: "run-1",
      cursor: "cursor-2",
      event: {
        kind: "execution",
        executionId: "main-1",
        revision: 4,
        // An `execution` event carries the whole fact; a partial one would be a
        // second shape of the same row.
        execution: { id: "main-1", role: "main", generation: "1", state: "waiting", revision: 4 },
      },
    },
    {
      type: "event",
      runId: "run-1",
      cursor: "cursor-3",
      event: {
        kind: "native_entry", executionId: "main-1", revision: 5,
        recordRef: "ohara://entry/e1?revision=1", position: 0,
      },
    },
    { type: "caught_up", runId: "run-1", cursor: "cursor-3" },
  ];
}

/** The arrangement a reader would have after opening a run, as inputs. */
function inputs(): ViewInputs {
  const opened = openView(emptyWorkspace("profile-1"), {
    kind: "open",
    viewId: "view-run",
    view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/main-1?revision=3" }, viewState: {} },
    placement: "tab",
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
  const closed = applyIntent(opened, { kind: "close", viewId: "view-run" }, {
    at: "2026-01-02T09:01:00.000Z", operationId: "op-2",
  }).snapshot;
  return viewInputs({
    workspace: closed,
    // The session surface shows the selected execution's own turns, so the
    // selected one is where the recorded entry has to land for the replay to be
    // observable. A child execution's entries are structure and stay out of it.
    selectedExecutionId: "main-1",
    bodies: new Map([["ohara://entry/e1?revision=1", "a body"]]),
    pending: [{ hostId: "host-1", requestId: "request-1", executionId: "main-1", answer: "stopping", answered: true }],
  });
}

function replay(): ProjectionState {
  const store = new InMemoryProjectionStore();
  for (const frame of recorded()) store.apply(frame);
  return store.state();
}

describe("a recorded frame sequence", () => {
  it("reaches the same projection state twice", () => {
    // The precondition for the claim below is about the *projection*, not the
    // derivation: replaying the frames twice has to produce equal state, or a
    // difference in the view could belong to either half and the comparison below
    // would be testing two things at once. Comparing the derived view to itself
    // would be the tautology this replaces.
    expect(replay()).toEqual(replay());
  });

  it("replays to the same view model, not merely the same connection state", () => {
    const first = deriveViewModel(replay(), inputs());
    const second = deriveViewModel(replay(), inputs());

    // These are the parts of the view a recorded sequence decides: which
    // executions exist and which one is selected, what the session reads, how far
    // the sequence got, and the arrangement the inputs supply.
    expect(first.executions).toEqual(second.executions);
    expect(first.session).toEqual(second.session);
    expect(first.executions.filter((row) => row.selected)).toEqual(second.executions.filter((row) => row.selected));
    expect(first.connection).toEqual(second.connection);
    expect(first.layout).toEqual(second.layout);
  });

  it("produces the states the sequence recorded, not the ones it started with", () => {
    // A replay that reproduced only the snapshot would pass an equality check
    // against itself while ignoring the events after it. Both facts below come
    // from events, not from the snapshot: the execution's state and the entry's
    // presence.
    const derived = deriveViewModel(replay(), inputs());
    const main = derived.executions.find((row) => row.id === "main-1");

    expect(main?.state).toBe("waiting");
    expect(derived.session.map((row) => row.entryRef)).toEqual(["ohara://entry/e1?revision=1"]);
    expect(derived.connection.state).toBe("live");
    expect(derived.connection.lastConfirmedRevision).toBe(5);
  });

  it("derives the same output from equal state, whatever produced it", () => {
    // Purity stated without the frames: the same state value, reached two ways,
    // has to derive to the same view. This is what a clock or a random id in the
    // derivation would break.
    const state = replay();
    const copy: ProjectionState = {
      ...state,
      executions: new Map(state.executions),
      entries: new Map(state.entries),
      checkpoints: new Map(state.checkpoints),
    };

    expect(deriveViewModel(state, inputs())).toEqual(deriveViewModel(copy, inputs()));
  });

  it("does not mutate the state it derives from", () => {
    // A derivation that wrote to the state would make the second replay differ
    // from the first while both were "the same" sequence.
    const state = replay();
    const before = { ...state, executions: new Map(state.executions) };

    deriveViewModel(state, inputs());

    expect(state.executions).toEqual(before.executions);
    expect(state.confirmedRevision).toBe(before.confirmedRevision);
  });
});
