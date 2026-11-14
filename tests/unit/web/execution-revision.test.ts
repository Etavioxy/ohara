import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

function snapshot(): ServerFrame {
  return {
    type: "snapshot",
    runId: "execution-1",
    cursor: "c1",
    state: {
      executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 3 }],
      checkpoints: [],
      activeEntryRefs: [],
    },
  };
}

describe("execution revision in the projection", () => {
  it("keeps the execution's own revision when a native entry arrives", () => {
    // The event's `revision` is the durable sequence, which orders frames. It is
    // not the execution's revision, and writing it into the row makes a control
    // submission compare a sequence number against a control revision.
    const store = new InMemoryProjectionStore();
    store.apply(snapshot());

    store.apply({
      type: "event",
      runId: "execution-1",
      event: {
        kind: "native_entry", executionId: "execution-1", revision: 41,
        recordRef: "ohara://session_entry/e1?revision=1", position: 0,
      },
    });

    expect(store.state().executions.get("execution-1")?.revision).toBe(3);
  });

  it("keeps the execution's own revision when a checkpoint event arrives", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshot());

    store.apply({
      type: "event",
      runId: "execution-1",
      event: { kind: "checkpoint", executionId: "execution-1", revision: 42, recordRef: "ohara://checkpoint/c1?revision=1" },
    });

    expect(store.state().executions.get("execution-1")?.revision).toBe(3);
  });

  it("takes the revision from an execution event, which carries the fact", () => {
    const store = new InMemoryProjectionStore();
    store.apply(snapshot());

    store.apply({
      type: "event",
      runId: "execution-1",
      event: {
        kind: "execution", executionId: "execution-1", revision: 43,
        execution: { id: "execution-1", role: "main", generation: "1", state: "waiting", revision: 4 },
      },
    });

    expect(store.state().executions.get("execution-1")?.revision).toBe(4);
    expect(store.state().executions.get("execution-1")?.state).toBe("waiting");
  });

  it("still advances the confirmed position from the sequence", () => {
    // The sequence is what the client's confirmed position is measured in, so
    // separating it from the execution revision must not lose it.
    const store = new InMemoryProjectionStore();
    store.apply(snapshot());

    store.apply({
      type: "event",
      runId: "execution-1",
      event: {
        kind: "native_entry", executionId: "execution-1", revision: 41,
        recordRef: "ohara://session_entry/e1?revision=1", position: 0,
      },
    });

    expect(store.state().confirmedRevision).toBe(41);
  });
});
