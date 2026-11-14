import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../web/link/projection-store.js";
import { deriveViewModel } from "../../../web/link/view-model.js";
import type { ServerFrame } from "../../../web/link/observation-socket.js";
import { emptyWorkspace, openPage } from "../../../web/link/workspace.js";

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

    expect(deriveViewModel(state)).toEqual(deriveViewModel(state));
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
      deriveViewModel(state);
    } finally {
      Date.now = realNow;
    }

    expect(called).toBe(false);
  });

  it("reports connection state separately from execution state", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "offline" });

    const view = deriveViewModel(store.state());

    expect(view.connection.state).toBe("offline");
    expect(view.executions[0]?.state).toBe("running");
  });

  it("disables mutating controls while offline", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "offline" });

    const view = deriveViewModel(store.state());

    expect(view.controls.stop).toBe(false);
  });

  it("reports control availability without constructing an action payload", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "live" });

    const view = deriveViewModel(store.state());

    expect(view.controls).toEqual({ stop: true, resume: true, fork: true });
    expect(JSON.stringify(view.controls)).not.toContain("kind");
  });

  it("nests a child execution's rows under its parent relation", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-2", revision: 2, recordRef: "entry-child" },
    });

    const view = deriveViewModel(store.state());
    const childRow = view.trajectory.find((row) => row.entryRef === "entry-child");

    expect(childRow?.depth).toBe(1);
    expect(view.executions.filter((execution) => execution.role === "child")).toHaveLength(1);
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

    const view = deriveViewModel(state);

    expect(view.trajectory.map((row) => row.entryRef)).toEqual(["a", "b", "c"]);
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

    const view = deriveViewModel(state);

    expect(view.trajectory[0]?.streaming).toBe(true);
  });

  it("shows the last confirmed revision", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "execution", executionId: "execution-1", revision: 7, recordRef: "r" },
    });

    const view = deriveViewModel(store.state());

    expect(view.connection.lastConfirmedRevision).toBe(7);
  });

  it("selects the main execution by default", () => {
    const store = seeded();

    const view = deriveViewModel(store.state());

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

    const view = deriveViewModel(store.state(), { bodies: new Map([["entry-1", "The confirmed finding."]]) });

    expect(view.trajectory[0]?.body).toBe("The confirmed finding.");
  });

  it("leaves a body empty when its record has not been read, rather than inventing text", () => {
    const store = seeded();
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: { kind: "native_entry", executionId: "execution-1", revision: 4, recordRef: "entry-1" },
    });

    const view = deriveViewModel(store.state());

    expect(view.trajectory[0]?.body).toBe("");
  });

  it("selects the execution the page asked for and falls back to main for an unknown one", () => {
    const store = seeded();

    expect(deriveViewModel(store.state(), { selectedExecutionId: "execution-2" })
      .executions.find((execution) => execution.selected)?.id).toBe("execution-2");
    expect(deriveViewModel(store.state(), { selectedExecutionId: "absent" })
      .executions.find((execution) => execution.selected)?.role).toBe("main");
  });

  it("renders the saved split arrangement with its focused page", () => {
    const store = seeded();
    const workspace = openPage(emptyWorkspace("profile-1"), {
      kind: "open", pageId: "page-report",
      page: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

    const view = deriveViewModel(store.state(), { workspace });

    expect(view.layout.kind).toBe("split");
    expect(view.activePage?.kind).toBe("presentation");
    expect(view.activePage?.title).toBe("Report");
  });

  it("keeps an unresolvable saved page visible as unavailable", () => {
    const store = seeded();
    const workspace = emptyWorkspace("profile-1");
    const broken = {
      ...workspace,
      windows: [{ ...workspace.windows[0]!, root: { kind: "tabs" as const, id: "group-1", pageIds: ["page-gone"], activePageId: "page-gone" } }],
    };

    const view = deriveViewModel(store.state(), { workspace: broken });

    expect(view.activePage).toMatchObject({ pageId: "page-gone", unavailable: "unknown_page" });
  });
});
