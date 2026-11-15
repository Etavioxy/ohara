import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "./view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";
import { emptyWorkspace, openView } from "../../../app/link/workspace.js";

function seeded(): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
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
  } satisfies ServerFrame);
  return store;
}

describe("deriveViewModel", () => {
  it("is pure: the same state yields the same view model", () => {
    const store = seeded();
    const state = store.state();

    expect(deriveViewModel(state, viewInputs())).toEqual(deriveViewModel(state, viewInputs()));
  });

  it("does not read the clock", () => {
    const store = seeded();
    const state = store.state();
    const realNow = Date.now;
    let called = false;
    Date.now = () => {
      called = true;
      return realNow();
    };
    try {
      deriveViewModel(state, viewInputs());
    } finally {
      Date.now = realNow;
    }

    expect(called).toBe(false);
  });

  it("reports connection state separately from execution state", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "offline" });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.connection.state).toBe("offline");
    expect(view.executions[0]?.state).toBe("running");
  });

  it("disables mutating controls while offline", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "offline" });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.controls.stop).toBe(false);
  });

  it("reports control availability without constructing an action payload", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "live" });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.controls).toEqual({ stop: true, resume: true, fork: true });
    expect(JSON.stringify(view.controls)).not.toContain("kind");
  });

  it("keeps a child execution out of the session surface", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-2", revision: 2, recordRef: "entry-child" },
    });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.session.map((turn) => turn.entryRef)).not.toContain("entry-child");
    expect(view.executions.filter((execution) => execution.role === "child")).toHaveLength(1);
  });

  it("reports the trajectory as available once the selected execution has recorded structure", () => {
    // The inspector opens for the selected execution's own structure. Requiring
    // another execution's entries would deny the modal to a run that never
    // recursed, which is most of them.
    const store = seeded();
    expect(deriveViewModel(store.state(), viewInputs()).trajectoryAvailable).toBe(false);

    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-1", revision: 4, recordRef: "entry-main" },
    });

    expect(deriveViewModel(store.state(), viewInputs()).trajectoryAvailable).toBe(true);
  });

  it("orders rows by native entry position then stable identity", () => {
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot",
      runId: "execution-1",
      cursor: "c",
      state: { executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }], checkpoints: [], activeEntryRefs: [] },
    });
    const state = {
      ...store.state(),
      entries: new Map([
        ["b", { entryRef: "b", sessionId: "execution-1", position: 2, kind: "message" as const }],
        ["a", { entryRef: "a", sessionId: "execution-1", position: 1, kind: "message" as const }],
        ["c", { entryRef: "c", sessionId: "execution-1", position: 2, kind: "message" as const }],
      ]),
    };

    const view = deriveViewModel(state, viewInputs());

    expect(view.session.map((turn) => turn.entryRef)).toEqual(["a", "b", "c"]);
  });

  it("marks a row streaming while a delta is open for its execution", () => {
    const store = seeded();
    store.apply({ type: "delta", executionId: "execution-1", streamId: "s1", text: "hel" });
    const state = {
      ...store.state(),
      entries: new Map([
        ["e1", { entryRef: "e1", sessionId: "execution-1", position: 1, kind: "message" as const }],
      ]),
    };

    const view = deriveViewModel(state, viewInputs());

    expect(view.session[0]?.streaming).toBe(true);
  });

  it("shows the last confirmed revision", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "execution", executionId: "execution-1", revision: 7, recordRef: "r" },
    });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.connection.lastConfirmedRevision).toBe(7);
  });

  it("selects the main execution by default", () => {
    const store = seeded();

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.executions.find((execution) => execution.selected)?.role).toBe("main");
  });

  it("renders a confirmed record body instead of an empty placeholder", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-1", revision: 4, recordRef: "entry-1" },
    });
    // The published record holds the whole native entry; the turn's text is
    // inside it, not the body itself.
    const body = JSON.stringify({
      type: "message", id: "entry-1", parentId: null, timestamp: "2026-01-02T09:00:00.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "The confirmed finding." }] },
    });

    const view = deriveViewModel(store.state(), viewInputs({ bodies: new Map([["entry-1", body]]) }));

    expect(view.session[0]?.body).toBe("The confirmed finding.");
  });

  it("leaves a body empty when its record has not been read, rather than inventing text", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-1", revision: 4, recordRef: "entry-1" },
    });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.session[0]?.body).toBe("");
  });

  it("selects the execution the view asked for and falls back to main for an unknown one", () => {
    const store = seeded();

    expect(deriveViewModel(store.state(), viewInputs({ selectedExecutionId: "execution-2" }))
      .executions.find((execution) => execution.selected)?.id).toBe("execution-2");
    expect(deriveViewModel(store.state(), viewInputs({ selectedExecutionId: "absent" }))
      .executions.find((execution) => execution.selected)?.role).toBe("main");
  });

  it("renders the saved split arrangement with its focused view", () => {
    const store = seeded();
    const workspace = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

    const view = deriveViewModel(store.state(), viewInputs({ workspace }));

    expect(view.layout.kind).toBe("split");
    expect(view.activeView?.kind).toBe("presentation");
    expect(view.activeView?.title).toBe("Report");
  });

  it("keeps an unresolvable saved view visible as unavailable", () => {
    const store = seeded();
    const workspace = emptyWorkspace("profile-1");
    const broken = {
      ...workspace,
      windows: [{ ...workspace.windows[0]!, root: { kind: "tabs" as const, id: "group-1", viewIds: ["view-gone"], activeViewId: "view-gone" } }],
    };

    const view = deriveViewModel(store.state(), viewInputs({ workspace: broken }));

    expect(view.activeView).toMatchObject({ viewId: "view-gone", unavailable: "unknown_view" });
  });
});
