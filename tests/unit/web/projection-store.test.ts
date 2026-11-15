import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore, emptyProjectionState } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

function snapshotFrame(): ServerFrame {
  return {
    type: "snapshot",
    runId: "execution-1",
    cursor: "cursor-1",
    state: {
      executions: [
        { id: "execution-1", role: "main", generation: "1", state: "running", revision: 3 },
        { id: "execution-2", role: "child", parentId: "execution-1", generation: "1", state: "running", revision: 1 },
      ],
      checkpoints: [{ id: "checkpoint-1", executionId: "execution-1", resumable: true, positionRef: "p" }],
      activeEntryRefs: [],
    },
  };
}

describe("published presentations", () => {
  it("records a presentation the run publishes after the attachment", () => {
    // The snapshot is where an attachment starts, not the last word on what the
    // run has published. A presentation that arrives live is the run showing
    // something now, so dropping it would leave the display stuck on whatever
    // was published before this client connected.
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "cursor-2",
      event: {
        kind: "presentation", executionId: "execution-1", revision: 4,
        recordRef: "ohara://report/report-9?revision=1",
      },
    });

    expect(store.state().presentationRefs).toEqual(["ohara://report/report-9?revision=1"]);
    expect(deriveViewModel(store.state(), viewInputs()).mainDisplay).toEqual({
      kind: "report", recordRef: "ohara://report/report-9?revision=1",
    });
  });

  it("keeps one reference per presentation, however often it is announced", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());
    const announced = {
      type: "event",
      runId: "execution-1",
      cursor: "cursor-2",
      event: {
        kind: "presentation", executionId: "execution-1", revision: 4,
        recordRef: "ohara://report/report-9?revision=1",
      },
    } satisfies ServerFrame;

    store.apply(announced);
    store.apply({ ...announced, cursor: "cursor-3" });

    expect(store.state().presentationRefs).toEqual(["ohara://report/report-9?revision=1"]);
  });
});

describe("ProjectionStore", () => {
  it("applies a snapshot and records the cursor", () => {
    const store = new InMemoryProjectionStore();

    const outcome = store.apply(snapshotFrame());

    expect(outcome).toEqual({ kind: "applied", advanced: true });
    expect(store.state().cursor).toBe("cursor-1");
    expect(store.state().executions.size).toBe(2);
  });

  it("restores the active native entries carried by a snapshot", () => {
    // The snapshot names references and their branch order, not the kind or the
    // recorded position of each entry: a restore states what it was told and
    // leaves the rest to the `native_entry` event that carries it.
    const store = new InMemoryProjectionStore();

    store.apply({
      type: "snapshot",
      runId: "execution-1",
      cursor: "cursor-1",
      state: {
        executions: [{
          id: "execution-1", role: "main", generation: "1", state: "running", revision: 3,
          activeEntryRefs: ["ohara://session_entry/entry-1?revision=1", "ohara://session_entry/entry-2?revision=1"],
        }],
        checkpoints: [],
        presentationRefs: [],
      },
    });

    expect([...store.state().entries.values()]).toEqual([
      {
        entryRef: "ohara://session_entry/entry-1?revision=1", sessionId: "execution-1", position: 0,
      },
      {
        entryRef: "ohara://session_entry/entry-2?revision=1", sessionId: "execution-1", position: 1,
      },
    ]);
  });

  it("leaves the attached projection alone when an error answers a request", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    // A refused selection names the request it answers. Selection never changes
    // the subscription, so its refusal cannot clear the run being observed.
    const outcome = store.apply({
      type: "error", requestId: "select-1", code: "forbidden",
      message: "the execution is not observable in the attached run",
    });

    expect(outcome).toEqual({ kind: "request_refused", code: "forbidden" });
    expect(store.state().executions.size).toBe(2);
    expect(store.state().cursor).toBe("cursor-1");
    expect(store.state().unavailable).toBeUndefined();
  });

  it("keeps the refusal of one request so the reader can be told about it", () => {
    // A refused selection is a result the host reported. Dropping it would make
    // the reader's action look like it worked, and the projection would show the
    // execution it asked for as if it had been selected.
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    store.apply({
      type: "error", requestId: "select-child-9", code: "forbidden",
      message: "the execution is not observable in the attached run",
    });

    expect(store.state().refusedRequest).toEqual({
      requestId: "select-child-9", code: "forbidden",
      message: "the execution is not observable in the attached run",
    });
  });

  it("forgets a request refusal once the host answers with something else", () => {
    // The refusal describes one request. Keeping it after the next accepted
    // frame would report a stale failure against work that has moved on.
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());
    store.apply({ type: "error", requestId: "select-child-9", code: "forbidden", message: "no" });

    store.apply({
      type: "event", runId: "execution-1", cursor: "cursor-2",
      event: {
        kind: "execution", executionId: "execution-1", revision: 4,
        execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 4 },
      },
    });

    expect(store.state().refusedRequest).toBeUndefined();
  });

  it("does not report the run unavailable for a frame the client sent badly", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    // `malformed_frame` and `unknown_frame` describe the client's own frame.
    // Only the refusals the contract names make a run unavailable.
    const outcome = store.apply({ type: "error", code: "unknown_frame", message: "unknown frame type" });

    expect(outcome).toEqual({ kind: "ignored", reason: "frame_rejected" });
    expect(store.state().executions.size).toBe(2);
    expect(store.state().unavailable).toBeUndefined();
  });

  it("records a refusal so the view can show the run as unavailable", () => {
    const store = new InMemoryProjectionStore();

    const outcome = store.apply({
      type: "error", code: "forbidden", message: "the run is not observable",
    });

    expect(outcome).toEqual({ kind: "refused", code: "forbidden" });
    expect(store.state().unavailable).toEqual({
      code: "forbidden", message: "the run is not observable",
    });
  });

  it("clears a recorded refusal when a later attachment succeeds", () => {
    const store = new InMemoryProjectionStore();
    store.apply({ type: "error", code: "forbidden", message: "the run is not observable" });

    store.apply(snapshotFrame());

    expect(store.state().unavailable).toBeUndefined();
  });

  it("does not throw on any well-formed frame", () => {
    const store = new InMemoryProjectionStore();
    const frames: ServerFrame[] = [
      { type: "authenticated", principalId: "user-1" },
      snapshotFrame(),
      { type: "event", runId: "execution-1", cursor: "c2", event: { kind: "execution", executionId: "execution-1", revision: 4, recordRef: "r" } },
      { type: "delta", executionId: "execution-1", streamId: "s1", text: "hel" },
      { type: "caught_up", runId: "execution-1", cursor: "c3" },
      { type: "reset_required", runId: "execution-1" },
      { type: "error", code: "x", message: "y" },
    ];

    for (const frame of frames) {
      expect(() => store.apply(frame)).not.toThrow();
    }
  });

  it("returns ignored with a reason for a frame it cannot apply", () => {
    const store = new InMemoryProjectionStore();

    const outcome = store.apply({ type: "event", runId: "other-run", event: { kind: "execution", executionId: "e", revision: 1, recordRef: "r" } });

    expect(outcome).toEqual({ kind: "ignored", reason: "unknown_run" });
  });

  it("separates stale_revision from unknown_run", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    const stale = store.apply({
      type: "event",
      runId: "execution-1",
      event: { kind: "execution", executionId: "execution-1", revision: 1, recordRef: "r" },
    });
    const unknown = store.apply({
      type: "event",
      runId: "absent-run",
      event: { kind: "execution", executionId: "execution-1", revision: 9, recordRef: "r" },
    });

    expect(stale).toEqual({ kind: "ignored", reason: "stale_revision" });
    expect(unknown).toEqual({ kind: "ignored", reason: "unknown_run" });
  });

  it("does not advance the cursor or confirmed revision on a delta", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());
    const before = store.state();

    const outcome = store.apply({ type: "delta", executionId: "execution-1", streamId: "s1", text: "hel" });

    expect(outcome).toEqual({ kind: "applied", advanced: false });
    expect(store.state().cursor).toBe(before.cursor);
    expect(store.state().confirmedRevision).toBe(before.confirmedRevision);
    expect(store.state().deltas.get("execution-1:s1")).toBe("hel");
  });

  it("accumulates deltas for the same stream", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());

    store.apply({ type: "delta", executionId: "execution-1", streamId: "s1", text: "hel" });
    store.apply({ type: "delta", executionId: "execution-1", streamId: "s1", text: "lo" });

    expect(store.state().deltas.get("execution-1:s1")).toBe("hello");
  });

  it("clears the durable projection on reset_required without going offline", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshotFrame());
    store.apply({ type: "connection", state: "live" });

    const outcome = store.apply({ type: "reset_required", runId: "execution-1" });

    expect(outcome).toEqual({ kind: "reset_required" });
    expect(store.state().executions.size).toBe(0);
    expect(store.state().cursor).toBeUndefined();
    expect(store.state().connection).toBe("live");
  });

  it("notifies subscribers on every applied frame", () => {
    const store = new InMemoryProjectionStore();
    const seen: number[] = [];
    store.subscribe((state) => seen.push(state.executions.size));

    store.apply(snapshotFrame());

    expect(seen).toEqual([2]);
  });

  it("starts from an empty projection", () => {
    const state = emptyProjectionState();

    expect(state.executions.size).toBe(0);
    expect(state.confirmedRevision).toBe(0);
  });
});

describe("ProjectionStore connection frames", () => {
  it("takes the connection state through apply so a recorded sequence replays it", () => {
    const store = new InMemoryProjectionStore();
    const recorded: ServerFrame[] = [
      { type: "connection", state: "live" },
      snapshotFrame(),
      { type: "connection", state: "reconnecting" },
    ];

    for (const frame of recorded) store.apply(frame);

    expect(store.state().connection).toBe("reconnecting");
  });

  it("replays the same connection state from the same recorded sequence", () => {
    const recorded: ServerFrame[] = [
      { type: "connection", state: "live" },
      snapshotFrame(),
      { type: "connection", state: "reconnecting" },
    ];
    const first = new InMemoryProjectionStore();
    const second = new InMemoryProjectionStore();

    for (const frame of recorded) first.apply(frame);
    for (const frame of recorded) second.apply(frame);

    // The point is that the connection state is part of the projection, so a
    // replay reproduces it rather than leaving it at the initial value.
    expect(first.state().connection).toBe("reconnecting");
    expect(deriveViewModel(first.state(), viewInputs())).toEqual(deriveViewModel(second.state(), viewInputs()));
  });

  it("ignores a connection frame whose state is not a known one", () => {
    const store = new InMemoryProjectionStore();

    const outcome = store.apply({ type: "connection", state: "bogus" });

    // The frame is malformed, not about an unknown run; the reason names the
    // frame's problem rather than a run's.
    expect(outcome).toEqual({ kind: "ignored", reason: "malformed_frame" });
  });
});
