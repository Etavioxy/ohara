import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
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
  it("derives the view model the contract describes", () => {
    const store = seeded();

    // The expected value is a worked example, not a second call: comparing the
    // function to itself with the same input can never disagree, so it would
    // pass even if the derivation read a clock or mutated its input.
    expect(deriveViewModel(store.state(), viewInputs())).toEqual({
      connection: { state: "connecting", lastConfirmedRevision: 0 },
      executions: [
        {
          id: "execution-1", role: "main", state: "running", selected: true, label: "main", depth: 0,
          stateToken: "var(--color-exec-running)", stateLabel: "running", stateShape: "▶",
        },
        {
          id: "execution-2", role: "child", state: "running", selected: false,
          label: "child 1", depth: 1, parentId: "execution-1",
          stateToken: "var(--color-exec-running)", stateLabel: "running", stateShape: "▶",
        },
      ],
      session: [],
      mainDisplay: { kind: "empty" },
      trajectoryAvailable: false,
      trajectory: [],
      checkpoints: [{ id: "checkpoint-1", executionId: "execution-1", resumable: true }],
      // Nothing is controllable while the connection has not confirmed a live
      // position, so the derivation offers no resume candidate either.
      resumeChoices: [],
      // Nothing is controllable while the connection has not confirmed a live
      // position, so a stop is not offered on a view that cannot submit one.
      controls: { stop: false, resume: false, fork: false, wake: false },
      pending: [],
      layout: {
        kind: "tabs", id: "group-1", focused: true, activeViewId: "view-home",
        views: [{ viewId: "view-home", kind: "home", title: "Home" }],
      },
      activeView: { viewId: "view-home", kind: "home", title: "Home" },
      commands: [
        { id: "command-palette", label: "Open command palette", shortcut: "Mod+K", enabled: true },
        { id: "new-tab", label: "New tab", shortcut: "Mod+T", enabled: true },
        { id: "close-view", label: "Close tab", shortcut: "Mod+W", enabled: true },
        { id: "split-right", label: "Split region to the right", shortcut: "Mod+\\", enabled: true },
        { id: "split-down", label: "Split region downward", shortcut: "Mod+Shift+\\", enabled: true },
        { id: "next-region", label: "Focus next region", shortcut: "Mod+]", enabled: false },
        { id: "previous-region", label: "Focus previous region", shortcut: "Mod+[", enabled: false },
        { id: "select-tab-1", label: "Select tab 1", shortcut: "Mod+1", enabled: true },
        { id: "select-tab-2", label: "Select tab 2", shortcut: "Mod+2", enabled: false },
        { id: "select-tab-3", label: "Select tab 3", shortcut: "Mod+3", enabled: false },
        { id: "select-tab-4", label: "Select tab 4", shortcut: "Mod+4", enabled: false },
        { id: "select-tab-5", label: "Select tab 5", shortcut: "Mod+5", enabled: false },
        { id: "select-tab-6", label: "Select tab 6", shortcut: "Mod+6", enabled: false },
        { id: "select-tab-7", label: "Select tab 7", shortcut: "Mod+7", enabled: false },
        { id: "select-tab-8", label: "Select tab 8", shortcut: "Mod+8", enabled: false },
        { id: "select-tab-9", label: "Select tab 9", shortcut: "Mod+9", enabled: false },
        { id: "dismiss", label: "Dismiss overlay, then clear selection", shortcut: "Escape", enabled: false },
      ],
      // The navigation surface names the application destinations against the host
      // this document was served from; the session list is reported unavailable
      // rather than empty, because no host feed lists past sessions.
      sidebar: {
        navigation: [
          { id: "navigation-search", label: "Search", view: { hostId: "host-test", kind: "search", target: {}, viewState: {} } },
          /*
            A destination whose kind declares a state opens with it, so the row produces a tab
            that would survive its own restore check. `search` and `configuration` declare none:
            one is a session and the other a document, both published beside the projection.
          */
          { id: "navigation-probe", label: "Probes", view: { hostId: "host-test", kind: "probe", target: {}, viewState: {
            calendar: { month: expect.any(String), timeZone: "UTC", metric: "published" },
            filters: { tags: [], tagMode: "all" }, listScrollPx: 0, matrix: { axis: "probe", collapsed: true },
          } } },
          { id: "navigation-memory", label: "Memory", view: { hostId: "host-test", kind: "memory", target: {}, viewState: {
            mode: "read", linkDirection: "outgoing", searchTerms: [], outlineCollapsed: false,
          } } },
          { id: "navigation-toolset", label: "Tools", view: { hostId: "host-test", kind: "toolset", target: {}, viewState: {
            expandedNodeIds: [], searchTerms: [], detailTab: "description", treeScrollPx: 0, detailScrollPx: 0,
          } } },
          { id: "navigation-storage", label: "Storage", view: { hostId: "host-test", kind: "storage", target: {}, viewState: {
            section: "usage", scrollPx: 0,
          } } },
          { id: "navigation-configuration", label: "Configuration", view: { hostId: "host-test", kind: "configuration", target: {}, viewState: {} } },
        ],
        sessions: { kind: "unavailable", reason: "This host does not list past sessions yet; the attached run is reachable from its Run tab." },
        visible: true,
      },
      // Nothing has confirmed a live position yet, so no follow-up can be sent; the
      // reason names that rather than leaving the reader with a disabled button.
      input: {
        available: false,
        effect: "activate",
        reason: "The connection is not live, so nothing can be sent to this execution.",
      },
      // No usage record was read, so every quantity is unknown rather than zero.
      usage: {
        observed: {
          inputTokens: { kind: "unknown", reason: "the host published no usage for this run" },
          outputTokens: { kind: "unknown", reason: "the host published no usage for this run" },
          cacheReadTokens: { kind: "unknown", reason: "the host published no usage for this run" },
          cacheWriteTokens: { kind: "unknown", reason: "the host published no usage for this run" },
        },
        estimated: [],
        billed: [],
        unavailableReason: "No usage has been reported for this run. Unknown is not zero.",
      },
    });
  });

  it("shows the newest published presentation, not the first", () => {
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot", runId: "execution-1", cursor: "cursor-1",
      state: {
        executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }],
        checkpoints: [],
        presentationRefs: ["ohara://report/report-1?revision=1", "ohara://report/report-2?revision=1"],
      },
    } satisfies ServerFrame);

    expect(deriveViewModel(store.state(), viewInputs()).mainDisplay).toEqual({
      kind: "report", recordRef: "ohara://report/report-2?revision=1",
    });
  });

  it("shows a published presentation as the main display", () => {
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot",
      runId: "execution-1",
      cursor: "cursor-1",
      state: {
        executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }],
        checkpoints: [],
        presentationRefs: ["ohara://report/report-1?revision=2"],
      },
    } satisfies ServerFrame);

    expect(deriveViewModel(store.state(), viewInputs()).mainDisplay).toEqual({
      kind: "report", recordRef: "ohara://report/report-1?revision=2",
    });
  });

  it("reports a refused run as unavailable instead of as an empty one", () => {
    const store = new InMemoryProjectionStore();
    store.apply({ type: "error", code: "forbidden", message: "the run is not observable" });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.unavailable).toEqual({ code: "forbidden", message: "the run is not observable" });
    // The run is not observable, so no control may be offered for it: a stop
    // submitted here would be a request against a run this principal cannot see.
    expect(view.controls).toEqual({ stop: false, resume: false, fork: false, wake: false });
  });

  it("reports a refused request without reporting the run unavailable", () => {
    // A refused selection answers one request. The run is still observable, so
    // the workspace shows why the action did not happen instead of declaring the
    // run gone.
    const store = seeded();
    store.apply({
      type: "error", requestId: "select-child-9", code: "forbidden",
      message: "the execution is not observable in the attached run",
    });

    const view = deriveViewModel(store.state(), viewInputs());

    expect(view.refusedRequest).toEqual({
      requestId: "select-child-9", code: "forbidden",
      message: "the execution is not observable in the attached run",
    });
    expect(view.unavailable).toBeUndefined();
  });

  it("is pure: two independently built stores holding the same state derive the same view", () => {
    // Two stores, not two calls on one: the point is that the derivation
    // depends on the state alone, so a second store built the same way must
    // produce the same view.
    expect(deriveViewModel(seeded().state(), viewInputs()))
      .toEqual(deriveViewModel(seeded().state(), viewInputs()));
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

    expect(view.controls).toEqual({ stop: true, resume: true, fork: true, wake: true });
    expect(JSON.stringify(view.controls)).not.toContain("kind");
  });

  it("offers a control for the execution it would submit against", () => {
    // The two answers are different on purpose: after a reader withdraws its
    // interest the display falls back to the run's main execution, while a
    // control still acts on the one the connection holds. Deriving availability
    // from the display would show Stop enabled for an execution it is not about.
    const store = seeded();
    store.apply({ type: "connection", state: "live" });

    const view = deriveViewModel(store.state(), viewInputs({ heldExecutionId: "execution-2" }));

    // The child executed none of the run's checkpoints, so resume and fork are
    // unavailable — and they are unavailable for the execution the stop names,
    // not for whichever one happens to be displayed.
    expect(view.controls).toEqual({ stop: true, resume: false, fork: false, wake: true });
  });

  it("offers no control for an execution the run reports as finished", () => {
    const store = seeded();
    store.apply({ type: "connection", state: "live" });
    store.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: {
        kind: "execution", executionId: "execution-1", revision: 4,
        execution: { id: "execution-1", role: "main", generation: "1", state: "stopped", revision: 4 },
      },
    });

    expect(deriveViewModel(store.state(), viewInputs()).controls.stop).toBe(false);
  });

  it("says whether a follow-up would queue or start work, and refuses one to a stopped execution", () => {
    // `docs/run-lifecycle.md` §Actions: "wake on a running execution queues a
    // follow-up at the next delivery boundary; on a waiting execution it activates
    // work… A stopped execution requires explicit resume, not an implicit wake."
    // The reader has to know which will happen before pressing Send, not after.
    const running = seeded();
    running.apply({ type: "connection", state: "live" });
    expect(deriveViewModel(running.state(), viewInputs()).input).toEqual({ available: true, effect: "queue" });

    const waiting = seeded();
    waiting.apply({ type: "connection", state: "live" });
    waiting.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: {
        kind: "execution", executionId: "execution-1", revision: 4,
        execution: { id: "execution-1", role: "main", generation: "1", state: "waiting", revision: 4 },
      },
    });
    expect(deriveViewModel(waiting.state(), viewInputs()).input.effect).toBe("activate");

    const stopped = seeded();
    stopped.apply({ type: "connection", state: "live" });
    stopped.apply({
      type: "event",
      runId: "execution-1",
      cursor: "c2",
      event: {
        kind: "execution", executionId: "execution-1", revision: 4,
        execution: { id: "execution-1", role: "main", generation: "1", state: "stopped", revision: 4 },
      },
    });
    const closed = deriveViewModel(stopped.state(), viewInputs());
    expect(closed.input.available).toBe(false);
    // The reason names what to do instead of leaving a greyed control unexplained.
    expect(closed.input.reason).toContain("resume");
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

  it("uses recorded instants and preserves untimed entries in the timeline model", () => {
    const store = seeded();
    for (const [index, entry] of ["with-time", "without-time"].entries()) {
      store.apply({ type: "event", runId: "execution-1", cursor: `timeline-${index}`,
        event: { kind: "native_entry", executionId: "execution-1", revision: 4 + index, recordRef: entry } });
    }
    const at = "2026-01-02T09:00:00.000Z";
    const bodies = new Map([["with-time", JSON.stringify({ type: "message", timestamp: at, message: { role: "user", content: [] } })]]);
    const { timeline } = deriveViewModel(store.state(), viewInputs({ bodies }));
    expect(timeline?.lanes[0]?.marks.map((mark) => [mark.markId, mark.at]).sort()).toEqual([
      ["checkpoint:checkpoint-1", undefined],
      ["with-time", at],
      ["without-time", undefined],
    ]);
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
        ["b", { entryRef: "b", sessionId: "execution-1", position: 2 }],
        ["a", { entryRef: "a", sessionId: "execution-1", position: 1 }],
        ["c", { entryRef: "c", sessionId: "execution-1", position: 2 }],
      ]),
    };

    const view = deriveViewModel(state, viewInputs());

    expect(view.session.map((turn) => turn.entryRef)).toEqual(["a", "b", "c"]);
  });

  it("keeps checkpoints in capture order rather than identifier order", () => {
    // A checkpoint id is a random UUID, so sorting by it invents a sequence with
    // no relation to when the frames were taken — and the control bar labels each
    // option by its position, which would then be a position nobody took. The
    // host reports them in capture order and the projection keeps that order.
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot",
      runId: "execution-1",
      cursor: "c",
      state: {
        executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }],
        checkpoints: [
          { id: "c9a1", executionId: "execution-1", resumable: true, positionRef: "p1" },
          { id: "a4f2", executionId: "execution-1", resumable: true, positionRef: "p2" },
        ],
        activeEntryRefs: [],
      },
    });

    expect(deriveViewModel(store.state(), viewInputs()).checkpoints.map((row) => row.id)).toEqual(["c9a1", "a4f2"]);
  });

  it("marks a row streaming while a delta is open for its execution", () => {
    const store = seeded();
    store.apply({ type: "delta", executionId: "execution-1", streamId: "s1", text: "hel" });
    const state = {
      ...store.state(),
      entries: new Map([
        ["e1", { entryRef: "e1", sessionId: "execution-1", position: 1 }],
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

  it("does not present the attached run as the contents of another run tab", () => {
    const store = seeded();
    const workspace = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-other-run", placement: "tab",
      view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/other-run" }, viewState: {} },
    }, { at: "2026-01-02T09:00:00Z", operationId: "open-other" }).snapshot;
    const view = deriveViewModel(store.state(), viewInputs({ workspace }));
    expect(view.activeView).toMatchObject({ viewId: "view-other-run", awaitingRun: true });
    expect(view.controls).toEqual({ stop: false, resume: false, fork: false, wake: false });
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

  it("renders a view whose declared state does not validate as unavailable, without dropping its neighbours", () => {
    /**
     * `docs/app-workspace.md` §View identity and navigation: "A domain view declares its own
     * serializable `viewState`". A payload that does not validate — an older build's shape, a
     * hand-edited row — must not reach the renderer as a half-restored state, and the refusal must
     * not cost the reader the rest of their layout.
     */
    const store = seeded();
    const workspace = emptyWorkspace("profile-1");
    const malformed = {
      ...workspace,
      views: [
        // A storage view without a section: required, and absent.
        { viewId: "view-bad", hostId: "host-test", kind: "storage" as const, target: {}, viewState: { scrollPx: 0 } },
        // A valid neighbour, to show the bad tab alone is degraded.
        { viewId: "view-good", hostId: null, kind: "home" as const, target: {}, viewState: {} },
      ],
      windows: [{
        ...workspace.windows[0]!,
        root: { kind: "tabs" as const, id: "group-1", viewIds: ["view-bad", "view-good"], activeViewId: "view-bad" },
      }],
    };

    const view = deriveViewModel(store.state(), viewInputs({ workspace: malformed }));

    expect(view.activeView).toMatchObject({ viewId: "view-bad", unavailable: "invalid_view_state" });
    // The tab bar still shows both: one unavailable view is not a broken window.
    const layout = view.layout;
    expect(layout.kind === "tabs" ? layout.views.map((row) => row.viewId) : []).toEqual(["view-bad", "view-good"]);
    expect(layout.kind === "tabs" ? layout.views.find((row) => row.viewId === "view-good")?.unavailable : "x")
      .toBeUndefined();
  });
});
