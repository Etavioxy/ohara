import { describe, expect, it } from "vitest";
import { executionFactOf, workspaceEventOf, type WorkspaceEventSources } from "../../../src/host/observation-events.js";
import type { EventInput, ExecutionRow, NativeEntryRow } from "../../../src/storage/execution-store.js";

function event(overrides: Partial<EventInput> = {}): EventInput {
  return {
    rootRunId: "run-1",
    executionId: "execution-1",
    generation: "1",
    kind: "native_entry",
    payloadRef: "ohara://session_entry/entry-1?revision=1",
    nativeSessionId: "session-1",
    nativeEntryId: "entry-1",
    sourceKey: "native:session-1:entry-1",
    policyRef: "policy-1",
    recordedAt: "2026-01-02T09:00:00.000Z",
    ...overrides,
  };
}

function sources(overrides: Partial<WorkspaceEventSources> = {}): WorkspaceEventSources {
  const row: ExecutionRow = {
    id: "execution-1", rootRunId: "run-1", role: "child", parentId: "execution-0",
    activeGeneration: "2", state: "waiting", revision: 4,
  };
  const entry: NativeEntryRow = {
    sessionId: "session-1", entryId: "entry-1", parentEntryId: "entry-0",
    position: 3, sessionLocator: "sessions/session-1.jsonl",
  };
  return {
    executionOf: (id) => (id === "execution-1" ? row : undefined),
    nativeEntryOf: (sessionId, entryId) => (sessionId === "session-1" && entryId === "entry-1" ? entry : undefined),
    ...overrides,
  };
}

describe("workspace event projection", () => {
  it("carries the whole execution fact so a client can add an identity it never saw", () => {
    const projected = workspaceEventOf(event({ kind: "execution", payloadRef: undefined }), 7, sources());

    expect(projected).toEqual({
      kind: "execution",
      executionId: "execution-1",
      revision: 7,
      execution: {
        id: "execution-1", role: "child", parentId: "execution-0",
        generation: "2", state: "waiting", revision: 4,
      },
    });
  });

  it("reads the execution fact from the authoritative row, not from a second copy", () => {
    const row: ExecutionRow = {
      id: "execution-1", rootRunId: "run-1", role: "main",
      activeGeneration: "1", state: "running", revision: 2,
    };

    expect(executionFactOf(row)).toEqual({
      id: "execution-1", role: "main", generation: "1", state: "running", revision: 2,
    });
  });

  it("orders a native entry by its indexed position and parent, not by arrival", () => {
    const projected = workspaceEventOf(event(), 9, sources());

    expect(projected).toEqual({
      kind: "native_entry",
      executionId: "execution-1",
      revision: 9,
      recordRef: "ohara://session_entry/entry-1?revision=1",
      position: 3,
      parentEntryRef: "entry-0",
    });
  });

  it("refuses a native entry the index does not know", () => {
    // Without the index row the client would place the entry at an invented
    // position; the event stays durable and is replayed on a later attach.
    expect(workspaceEventOf(event(), 9, sources({ nativeEntryOf: () => undefined }))).toBeUndefined();
  });

  it("refuses to publish an event that cannot name its object", () => {
    expect(workspaceEventOf(event({ payloadRef: undefined }), 7, sources())).toBeUndefined();
  });

  it("refuses an execution event whose row is gone", () => {
    expect(workspaceEventOf(event({ kind: "execution" }), 7, sources({ executionOf: () => undefined }))).toBeUndefined();
  });

  it("refuses an event kind the client contract does not define", () => {
    expect(workspaceEventOf(event({ kind: "internal_bookkeeping" }), 7, sources())).toBeUndefined();
  });

  it("carries every reference-bearing kind the client contract defines", () => {
    for (const kind of ["checkpoint", "invocation", "presentation", "usage"]) {
      expect(workspaceEventOf(event({ kind }), 1, sources())).toMatchObject({ kind, recordRef: event().payloadRef });
    }
  });

  it("carries the Fork direction so a client can tell a conversation from a task", () => {
    // `docs/views/run-workspace.md` §ExecutionRow declares `direction` among the row's fields, and
    // the fact is what a client reads: the store column alone reaches no viewer.
    const row: ExecutionRow = {
      id: "execution-1", rootRunId: "run-1", role: "fork", parentId: "run-1",
      activeGeneration: "1", state: "waiting", revision: 1, direction: "release_task",
    };

    expect(executionFactOf(row)).toEqual({
      id: "execution-1", role: "fork", parentId: "run-1", generation: "1", state: "waiting",
      revision: 1, direction: "release_task",
    });
  });

  it("leaves the direction absent for a row recorded before the column existed", () => {
    const row: ExecutionRow = {
      id: "execution-1", rootRunId: "run-1", role: "fork",
      activeGeneration: "1", state: "waiting", revision: 1,
    };

    // An absent key, not `"retain_task"`: a guessed direction would present an old Fork as
    // either a conversation or a task, and the contract says such a row reads as unknown.
    expect(executionFactOf(row)).not.toHaveProperty("direction");
  });
});
