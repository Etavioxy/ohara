import { describe, expect, it } from "vitest";
import {
  applyIntent,
  emptyWorkspace,
  historyClearScope,
  openView,
  type ViewIntent,
  type WorkspaceSnapshot,
} from "../../../app/link/workspace.js";
import { pageIdsOf, regionsOf } from "../../support/layout.js";

const runPage = { hostId: "host-1", kind: "run" as const, target: { recordRef: "ohara://execution/run-1?revision=1" }, viewState: {} };

function opened(): WorkspaceSnapshot {
  return openView(emptyWorkspace("profile-1"), {
    kind: "open", viewId: "view-run", view: runPage, placement: "tab",
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
}

describe("workspace layout", () => {
  it("keeps a pinned tab intact during unrelated navigation and bulk close", () => {
    const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-tabs" };
    const pinned = applyIntent(opened(), { kind: "pin_tab", viewId: "view-run", pinned: true }, context).snapshot;
    const navigated = openView(pinned, {
      kind: "open", viewId: "view-search", placement: "current",
      view: { hostId: "host-1", kind: "search", target: {}, viewState: {} },
    }, context).snapshot;
    expect(pageIdsOf(navigated)).toEqual(["view-home", "view-run", "view-search"]);
    const closed = applyIntent(navigated, { kind: "close_tabs", groupId: "group-1", mode: "unpinned" }, context).snapshot;
    expect(pageIdsOf(closed)).toEqual(["view-run"]);
    expect(applyIntent(closed, { kind: "restore_closed" }, context).snapshot.views.map((view) => view.kind)).toEqual(["run", "search"]);
  });
  it("starts on a home view in the focused column of a two-column arrangement", () => {
    // [app-experience](../docs/app-experience.md) §Default composition puts the
    // current execution's column beside a documents column. The execution rail
    // is the shell's, so the saved tree is the two content columns.
    const workspace = emptyWorkspace("profile-1");

    expect(workspace.views.map((view) => view.kind)).toEqual(["home"]);
    expect(workspace.windows).toHaveLength(1);
    const root = workspace.windows[0]?.root;
    expect(root?.kind).toBe("split");
    if (root?.kind !== "split") throw new Error("expected a split");
    expect(root.first.kind).toBe("tabs");
    expect(root.second.kind).toBe("tabs");
    // The focused column is the one holding the home view, so the first view the
    // reader opens lands where they are looking.
    expect(workspace.windows[0]?.focusedGroupId).toBe(root.first.id);
  });

  it("opens a view as a tab and records one meaningful operation", () => {
    const { snapshot, operation } = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", view: runPage, placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(snapshot.views.map((view) => view.viewId)).toEqual(["view-home", "view-run"]);
    expect(operation).toMatchObject({ kind: "page_open", viewId: "view-run" });
    expect(snapshot.revision).toBe(1);
  });

  it("gives a duplicate view its own identity and reading state", () => {
    const first = opened();
    const { snapshot } = openView(first, {
      kind: "open", viewId: "view-run-copy", view: { ...runPage, viewState: { anchor: "finding-2" } },
      placement: "tab", duplicateView: true,
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    const original = snapshot.views.find((view) => view.viewId === "view-run");
    const copy = snapshot.views.find((view) => view.viewId === "view-run-copy");
    expect(copy?.target).toEqual(original?.target);
    expect(copy?.viewState).toEqual({ anchor: "finding-2" });
    expect(original?.viewState).toEqual({});
  });

  it("activates an already matching view instead of opening a second one", () => {
    const first = opened();
    const { snapshot, operation } = openView(first, {
      kind: "open", viewId: "view-ignored", view: runPage, placement: "current",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    expect(snapshot.views).toHaveLength(2);
    expect(operation).toMatchObject({ kind: "page_open", viewId: "view-run" });
  });

  it("splits the focused column to the right and keeps the existing group", () => {
    // The default composition already has two columns, so a split adds a third
    // region beside the focused one rather than turning one region into two.
    const first = opened();
    const before = regionsOf(first).length;
    const { snapshot } = openView(first, {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" });

    expect(regionsOf(snapshot)).toHaveLength(before + 1);
    expect(pageIdsOf(snapshot)).toContain("view-report");
  });

  it("collapses the empty split branch its last tab closed", () => {
    // The default composition's own empty column is not a collapsed branch: it
    // never held a tab. What collapses is the branch a split created, once its
    // last tab closes — the region count returns to what it was before the split.
    const first = opened();
    const before = regionsOf(first).length;
    const split = openView(first, {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" }).snapshot;

    const { snapshot } = applyIntent(split, { kind: "close", viewId: "view-report" }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" });

    expect(regionsOf(snapshot)).toHaveLength(before);
    expect(pageIdsOf(snapshot)).not.toContain("view-report");
    expect(snapshot.views.map((view) => view.viewId)).toEqual(["view-home", "view-run"]);
    expect(snapshot.closedViews.map((view) => view.viewId)).toContain("view-report");
  });

  it("keeps the only tab in its split region when moving it within that region", () => {
    const context = { at: "2026-01-02T09:00:00Z", operationId: "move" };
    const split = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", view: runPage, placement: "split-right",
    }, context).snapshot;
    const destinationId = split.windows[0]!.focusedGroupId;
    const { snapshot } = applyIntent(split, { kind: "move", viewId: "view-run", destinationId, index: 0 }, context);
    expect(pageIdsOf(snapshot)).toEqual(pageIdsOf(split));
    expect(snapshot.windows[0]?.root).toEqual(split.windows[0]?.root);
  });

  it("leaves an empty window when the last view closes", () => {
    // app/spec.md: "an empty window remains a valid arrangement". Substituting
    // a view the user did not open would silently change what they saved.
    const workspace = emptyWorkspace("profile-1");
    const { snapshot } = applyIntent(workspace, { kind: "close", viewId: "view-home" }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(snapshot.views).toEqual([]);
    expect(snapshot.windows[0]?.root.kind).toBe("tabs");
    expect(snapshot.windows[0]?.root.kind === "tabs" ? snapshot.windows[0].root.viewIds : undefined).toEqual([]);
    // The closed view is retained, so it can be restored like any other.
    expect(snapshot.closedViews.map((view) => view.viewId)).toEqual(["view-home"]);
  });

  it("restores the most recently closed view with its own identity", () => {
    const first = opened();
    const closed = applyIntent(first, { kind: "close", viewId: "view-run" }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" }).snapshot;
    const { snapshot } = applyIntent(closed, { kind: "restore_closed" }, { at: "2026-01-02T09:04:00.000Z", operationId: "op-5" });

    expect(snapshot.views.map((view) => view.viewId)).toContain("view-run");
    expect(snapshot.closedViews.map((view) => view.viewId)).not.toContain("view-run");
  });

  it("clamps a resize ratio instead of storing an unusable layout", () => {
    const first = opened();
    const split = openView(first, {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" }).snapshot;
    const groupId = split.windows[0]!.root.id;

    const { snapshot } = applyIntent(split, { kind: "resize", groupId, ratio: 1.4 }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" });

    const root = snapshot.windows[0]!.root;
    if (root.kind !== "split") throw new Error("expected a split");
    expect(root.ratio).toBeLessThan(1);
    expect(root.ratio).toBeGreaterThan(0);
  });

  it("reports an unsupported placement instead of silently dropping the view", () => {
    const result = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", view: runPage, placement: "window",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(result.unsupported).toBe("window_placement");
    expect(result.snapshot.views.map((view) => view.viewId)).toEqual(["view-home"]);
  });

  it("keeps a view identity unique across the saved window set", () => {
    const first = opened();
    const { snapshot } = openView(first, {
      kind: "open", viewId: "view-run", view: runPage, placement: "split-right", duplicateView: true,
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" });

    const ids = pageIdsOf(snapshot);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("re-points a view at a new resource while keeping its identity and placement", () => {
    // A dataset replacement gives the run a new identity. The views reading it
    // must follow, but they are the same views: the user did not open a new one.
    const first = openView(emptyWorkspace("profile-1"), {
      kind: "open",
      viewId: "view-run",
      view: {
        hostId: "host-1",
        kind: "run",
        target: { recordRef: "ohara://execution/run-1?revision=1", revision: "1", anchor: "finding-2" },
        viewState: {},
      },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
    const { snapshot, operation } = applyIntent(
      first,
      { kind: "retarget", viewId: "view-run", recordRef: "ohara://execution/run-2" },
      { at: "2026-01-02T09:05:00.000Z", operationId: "op-6" },
    );

    const view = snapshot.views.find((candidate) => candidate.viewId === "view-run");
    expect(view?.target.recordRef).toBe("ohara://execution/run-2");
    // The replaced resource's revision and anchor are not carried over: they name
    // content in the dataset that is gone.
    expect(view?.target.revision).toBeUndefined();
    expect(view?.target.anchor).toBeUndefined();
    expect(view?.viewState).toEqual({});
    expect(snapshot.views.map((candidate) => candidate.viewId)).toEqual(["view-home", "view-run"]);
    expect(operation).toMatchObject({ kind: "retarget", viewId: "view-run" });
  });

  it("rejects a retarget that names an unknown view", () => {
    expect(() => applyIntent(opened(), { kind: "retarget", viewId: "absent", recordRef: "ohara://execution/run-2" }, {
      at: "2026-01-02T09:05:00.000Z", operationId: "op-6",
    })).toThrow("unknown_page");
  });

  it("rejects an intent that names an unknown view", () => {
    expect(() => applyIntent(opened(), { kind: "close", viewId: "absent" } as ViewIntent, {
      at: "2026-01-02T09:03:00.000Z", operationId: "op-4",
    })).toThrow("unknown_page");
  });
});

describe("workspace navigation", () => {
  it("restores a tab's own target, host and reading position in both directions", () => {
    const initial = opened();
    const context = { at: "2026-01-02T09:00:01.000Z", operationId: "op-2" };
    const next = {
      ...runPage,
      hostId: "host-2",
      target: { recordRef: "ohara://execution/run-2", anchor: "message-2" },
      viewState: { anchor: "message-2" },
    };
    const current = openView(initial, {
      kind: "open", viewId: "unused", view: next, placement: "current",
    }, context).snapshot;
    const back = applyIntent(current, { kind: "navigate", viewId: "view-run", direction: "back" }, context);
    expect(back.snapshot.views).toEqual(initial.views);
    expect(back.snapshot.windows).toEqual(initial.windows);
    expect(back.operation).toMatchObject({ kind: "navigate", viewId: "view-run" });
    const forward = applyIntent(back.snapshot, { kind: "navigate", viewId: "view-run", direction: "forward" }, context);
    expect(forward.snapshot.views).toEqual([{ ...next, viewId: "view-run" }, initial.views[0]].reverse());
  });
});

describe("search filters", () => {
  const searchView = (criteria: Record<string, unknown>): WorkspaceSnapshot => openView(emptyWorkspace("profile-1"), {
    kind: "open", viewId: "view-search",
    view: { hostId: "host-1", kind: "search", target: {}, viewState: criteria },
    placement: "tab",
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

  it("records a changed filter even when the text is unchanged", () => {
    /**
     * `docs/views/global-search.md` §Page contract declares kinds, tags with a mode and a date
     * range beside the text. A comparison that looked only at the text would leave the results
     * narrowed by the old filter while the view state claimed the new one, and the journal would
     * miss a filter change the reader did make.
     */
    const initial = searchView({ text: "parser" });
    const tagged = applyIntent(initial, {
      kind: "search_filters", viewId: "view-search",
      criteria: { text: "parser", tagKeys: ["rewrite"], tagMode: "all" },
    }, { at: "2026-01-02T09:00:01.000Z", operationId: "op-2" });

    expect(tagged.operation).toMatchObject({ kind: "filter_change", viewId: "view-search" });
    expect(tagged.snapshot.views.find((view) => view.viewId === "view-search")?.viewState)
      .toMatchObject({ tagKeys: ["rewrite"], tagMode: "all" });

    // A date range alone is also a change.
    const dated = applyIntent(initial, {
      kind: "search_filters", viewId: "view-search",
      criteria: { text: "parser", date: { from: "2026-01-01", until: "2026-02-01", timeZone: "UTC" } },
    }, { at: "2026-01-02T09:00:02.000Z", operationId: "op-3" });
    expect(dated.operation).toMatchObject({ kind: "filter_change" });
  });

  it("treats an identical filter set as no change, whatever order the list arrived in", () => {
    const initial = searchView({ text: "parser", kinds: ["run", "memory"], tagKeys: ["a", "b"], tagMode: "any" });
    const same = applyIntent(initial, {
      kind: "search_filters", viewId: "view-search",
      criteria: { text: "parser", kinds: ["memory", "run"], tagKeys: ["b", "a"], tagMode: "any" },
    }, { at: "2026-01-02T09:00:03.000Z", operationId: "op-4" });

    // Two selections made in a different order are one query, so nothing is recorded.
    expect(same.operation).toBeUndefined();
    expect(same.snapshot.revision).toBe(initial.revision);
  });
});

describe("session archive", () => {
  const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-archive" };
  const sessionKey = { hostId: "host-1", executionId: "execution-1" };

  it("moves one session out of the default list without touching its views or execution", () => {
    // [app-experience](../docs/app-experience.md) §Session archive: archiving is
    // local session organisation. It leaves tabs open and writes nothing the host
    // reads, so neither the views nor their placement may move with it.
    const first = opened();
    const { snapshot, operation } = applyIntent(first, { kind: "session_archive", sessionKey, archived: true }, context);

    expect(snapshot.sessionArchive).toEqual([{ ...sessionKey, archived: true }]);
    expect(snapshot.views).toEqual(first.views);
    expect(snapshot.windows).toEqual(first.windows);
    expect(operation).toMatchObject({ kind: "session_archive", hostId: "host-1" });
  });

  it("keeps a user's name when the session is restored to the default list", () => {
    // Dropping the row on unarchive would lose the name the user gave it, and the
    // session would come back in the unnamed form they had already replaced.
    const named = applyIntent(opened(), {
      kind: "session_archive", sessionKey, archived: true, displayName: "Refactor the parser",
    }, context).snapshot;
    const restored = applyIntent(named, { kind: "session_archive", sessionKey, archived: false }, context);

    expect(restored.snapshot.sessionArchive).toEqual([{
      ...sessionKey, archived: false, displayName: "Refactor the parser",
    }]);
  });

  it("records one row for one session even when two hosts issue the same execution id", () => {
    const other = { hostId: "host-2", executionId: "execution-1" };
    const first = applyIntent(opened(), { kind: "session_archive", sessionKey, archived: true }, context).snapshot;
    const both = applyIntent(first, { kind: "session_archive", sessionKey: other, archived: true }, context).snapshot;

    expect(both.sessionArchive?.map((entry) => entry.hostId).sort()).toEqual(["host-1", "host-2"]);
    // Archiving the same session twice is one archive, not a second entry.
    const again = applyIntent(both, { kind: "session_archive", sessionKey, archived: true }, context);
    expect(again.operation).toBeUndefined();
    expect(again.snapshot).toBe(both);
  });
});

describe("clearing local state", () => {
  const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-clear" };

  it("clears closed views and navigation while keeping tabs, pins and drafts", () => {
    // `docs/app-workspace.md` §Clearing local state: Clear history removes the journal,
    // closed views, window history and navigation records, and does not remove drafts
    // or host records. The open tabs are not history, so they stay.
    const first = opened();
    const withPinned = applyIntent(first, { kind: "pin_tab", viewId: "view-run", pinned: true }, context).snapshot;
    const closed = applyIntent(withPinned, { kind: "close", viewId: "view-home" }, context).snapshot;

    const { snapshot, operation } = applyIntent(closed, { kind: "clear_history" }, context);

    expect(snapshot.closedViews).toEqual([]);
    expect(snapshot.navigation).toEqual([]);
    expect(snapshot.views.map((view) => view.viewId)).toEqual(["view-run"]);
    expect(snapshot.pinnedTabIds).toEqual(["view-run"]);
    expect(operation).toMatchObject({ kind: "history_cleared" });
  });

  it("reports the scope it would clear before clearing it", () => {
    const first = opened();
    const closed = applyIntent(first, { kind: "close", viewId: "view-home" }, context).snapshot;

    const scope = historyClearScope(closed);

    expect(scope.categories.find((category) => category.label === "Closed views")?.count).toBe(1);
    // The journal is not in the snapshot, so the scope does not invent a count for it.
    expect(scope.categories.map((category) => category.label)).toEqual(["Closed views", "Navigation records", "Recent"]);
  });

  it("drops Recent with the rest of the history", () => {
    // Clear history lists Recent among what it removes, and Recent lives in the snapshot.
    const first = opened();
    const withRecent: WorkspaceSnapshot = {
      ...first,
      recent: [{ hostId: "host-1", kind: "session", targetId: "run-1", open: runPage, openedAt: "2026-01-02T09:00:00.000Z" }],
    };

    const { snapshot } = applyIntent(withRecent, { kind: "clear_history" }, context);

    expect(snapshot.recent).toEqual([]);
    // Clearing history is not clearing the sessions themselves: the archive and the tabs stay.
    expect(snapshot.views.map((view) => view.viewId)).toEqual(["view-home", "view-run"]);
  });

  it("restores the default arrangement without dropping the views a reader had open", () => {
    // The entry "resets windows and tiling to the default composition, keeping views
    // and their reading state unless the user also chooses to close them."
    const first = opened();
    const split = openView(first, {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, context).snapshot;
    expect(split.views).toHaveLength(3);

    const { snapshot } = applyIntent(split, { kind: "restore_default_layout" }, context);

    expect(snapshot.views.map((view) => view.viewId).sort()).toEqual(split.views.map((view) => view.viewId).sort());
    // One window with the default two-column split, and every view inside it.
    expect(snapshot.windows).toHaveLength(1);
    expect(snapshot.windows[0]?.root.kind).toBe("split");
    expect(pageIdsOf(snapshot).sort()).toEqual(snapshot.views.map((view) => view.viewId).sort());
  });
});

describe("workspace shell", () => {
  it("hides the sidebar without closing a tab or rewriting the tree", () => {
    // [app-experience](../docs/app-experience.md) §Shared shell: hiding the
    // sidebar gives its width back to the tab area without closing any tabs. It
    // is presentation state beside the layout, so the tiling tree is identical
    // before and after.
    const first = opened();
    const window = first.windows[0]!;
    const { snapshot, operation } = applyIntent(
      first, { kind: "set_sidebar_visible", windowId: window.windowId, visible: false },
      { at: "2026-01-02T09:06:00.000Z", operationId: "op-sidebar" },
    );

    expect(snapshot.windows[0]?.sidebarVisible).toBe(false);
    expect(snapshot.windows[0]?.root).toEqual(window.root);
    expect(snapshot.views).toEqual(first.views);
    expect(operation).toMatchObject({ kind: "layout_change" });
  });

  it("reports an unknown window rather than hiding another window's sidebar", () => {
    const first = opened();
    const result = applyIntent(first, { kind: "set_sidebar_visible", windowId: "window-9", visible: false },
      { at: "2026-01-02T09:06:00.000Z", operationId: "op-sidebar" });

    expect(result.unsupported).toBe("unknown_window");
    expect(result.snapshot).toBe(first);
  });

  it("treats a snapshot without the field as visible and records no second operation", () => {
    // An older snapshot has no `sidebarVisible`. Reading it as hidden would start
    // the reader in a shell they never chose, and writing the default back would
    // journal a change nobody asked for.
    const first = opened();
    expect(first.windows[0]?.sidebarVisible).toBeUndefined();
    const shown = applyIntent(first, { kind: "set_sidebar_visible", windowId: "window-1", visible: true },
      { at: "2026-01-02T09:06:00.000Z", operationId: "op-sidebar" });

    expect(shown.operation).toBeUndefined();
    expect(shown.snapshot).toBe(first);
  });
});

describe("Recent", () => {
  it("records an explicit open and moves a reopened target to the top", () => {
    // `docs/app-workspace.md` §Workspace sidebar owns when an entry is written and what reopening the
    // same target does to it.
    const first = opened();
    expect(first.recent?.map((entry) => entry.targetId)).toEqual(["run-1"]);

    const later = openView(first, {
      kind: "open", viewId: "view-probe",
      view: { hostId: "host-1", kind: "probe", target: { recordRef: "ohara://probe/p-1" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:05:00.000Z", operationId: "op-probe" }).snapshot;
    const again = openView(later, {
      kind: "open", viewId: "view-run-again",
      view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:06:00.000Z", operationId: "op-run" }).snapshot;

    expect(again.recent?.map((entry) => [entry.kind, entry.targetId])).toEqual([["probe", "ohara://probe/p-1"], ["session", "run-1"]]);
  });

  it("writes nothing for a surface that is not a Recent object", () => {
    // The contract lists which surfaces are not Recent objects; this case names the one the reader
    // reaches most often. The whole list is compared, not its length: a replacement keeping the
    // count would pass a length check while changing what the list says.
    const first = opened();
    const before = JSON.stringify(first.recent);

    const configured = openView(first, {
      kind: "open", viewId: "view-configuration",
      view: { hostId: "host-1", kind: "configuration", target: { recordRef: "ohara://configuration" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:05:00.000Z", operationId: "op-config" }).snapshot;

    expect(JSON.stringify(configured.recent)).toBe(before);
  });

  it("keys a report by its revision, so two revisions are two entries", () => {
    // The contract calls a report's target a report revision. A key without one would make reopening
    // the revision the reader just opened reopen a different one they read before.
    const first = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-report-r7",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-r7" }).snapshot;
    const second = openView(first, {
      kind: "open", viewId: "view-report-r8",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1", revision: "8" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-r8" }).snapshot;
    // Reopening the first revision after closing its tab moves that entry rather than adding a third.
    // It has to be closed first: an open that finds the tab still there is "reopening an already-open
    // tab", which the same paragraph says writes nothing.
    const closed = applyIntent(second, { kind: "close", viewId: "view-report-r7" },
      { at: "2026-01-02T09:01:30.000Z", operationId: "op-close-r7" }).snapshot;
    const back = openView(closed, {
      kind: "open", viewId: "view-report-r7-again",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-r7-again" }).snapshot;

    expect(second.recent?.map((entry) => entry.targetId)).toEqual(["ohara://report/r1?revision=7", "ohara://report/r1?revision=8"]);
    expect(back.recent?.map((entry) => entry.targetId)).toEqual(["ohara://report/r1?revision=8", "ohara://report/r1?revision=7"]);
  });

  it("names one revision once when the reference already carries one", () => {
    // The host addresses a revision through the reference's own `revision` parameter, so the reference
    // a view holds can already name it. Appending a second parameter would leave two, and the key
    // would name neither — the reader's reopened revision would read as a third object.
    const opened = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=7", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

    expect(opened.recent?.map((entry) => entry.targetId)).toEqual(["ohara://report/r1?revision=7"]);
  });

  it("records no target for a reference whose revision it cannot place", () => {
    // A reference with no query string this build can reach has no place to name a revision, and no
    // other form for one is established. Recording the bare reference would collapse two revisions
    // into one row; recording an invented spelling would store an identity nothing reads back.
    const opened = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-report",
      view: { hostId: "host-1", kind: "presentation", target: { recordRef: "objects/ab/cdef", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

    // Nothing was written — the list is the one it started with, which is no list at all — but the
    // report tab still opened, so the omission is about the record and not about the view.
    expect(opened.recent).toBeUndefined();
    expect(opened.views).toHaveLength(2);
  });

  it("is not written by reopening a tab or restoring a closed view", () => {
    // Neither path is an explicit open, which is the only writer the contract names.
    const first = opened();
    const before = JSON.stringify(first.recent);

    const activated = applyIntent(first, { kind: "activate", viewId: "view-run" },
      { at: "2026-01-02T09:05:00.000Z", operationId: "op-activate" }).snapshot;
    const closed = applyIntent(activated, { kind: "close", viewId: "view-home" },
      { at: "2026-01-02T09:06:00.000Z", operationId: "op-close" }).snapshot;
    const restored = applyIntent(closed, { kind: "restore_closed" },
      { at: "2026-01-02T09:07:00.000Z", operationId: "op-restore" }).snapshot;

    expect(JSON.stringify(activated.recent)).toBe(before);
    expect(JSON.stringify(restored.recent)).toBe(before);
  });
});

describe("the snapshot an intent produces", () => {
  it("keeps no reference to the objects the caller passed", () => {
    /**
     * `docs/app-workspace.md` §State and meaningful operations persists snapshots in IndexedDB, and a
     * store takes a value rather than a reference. Handing the caller's own objects back inside the
     * snapshot therefore makes the saved workspace whatever the caller does next: a view state edited
     * after the open would rewrite a revision the device already committed.
     */
    const view = { hostId: "host-1", kind: "run" as const, target: { recordRef: "ohara://execution/run-1" }, viewState: { anchor: "finding-1" } };
    const { snapshot } = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", view, placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    view.target.recordRef = "ohara://execution/something-else";
    view.viewState.anchor = "finding-2";

    const stored = snapshot.views.find((candidate) => candidate.viewId === "view-run");
    expect(stored?.target.recordRef).toBe("ohara://execution/run-1");
    expect(stored?.viewState).toEqual({ anchor: "finding-1" });
  });

  it("stays storable when the caller's objects are proxies", () => {
    /**
     * The render layer passes the view model's own values, and `app/app-state.svelte.ts` holds that
     * model in `$state`, so what arrives here is a reactive proxy. A proxy cannot be structured-cloned
     * — `IDBObjectStore.put` throws `DataCloneError` — and the write that failed is the whole
     * snapshot, not the one field. The snapshot therefore has to be made of plain objects, whatever
     * it was built from.
     */
    const view = new Proxy({
      hostId: "host-1", kind: "run" as const,
      target: { recordRef: "ohara://execution/run-1" },
      viewState: {},
    }, {});
    const { snapshot } = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-run", view, placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(() => structuredClone(snapshot)).not.toThrow();
  });
});

describe("opening a report in a tab", () => {
  it("reuses a matching view and separates one revision from another", () => {
    /**
     * `docs/app-workspace.md`: a default tab open reuses a matching view for the same host, kind,
     * reference and revision, while a different revision opens its own view so two can be read
     * side by side. This is the reducer rule the transfer relies on, checked here rather than in a
     * component.
     */
    const opened = openView(emptyWorkspace("profile-1"), {
      kind: "open", viewId: "view-report-r7",
      view: { hostId: "host-1", kind: "presentation",
        target: { recordRef: "ohara://report/r1", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;

    // The same target reuses the view it already has.
    const again = openView(opened, {
      kind: "open", viewId: "another-requested-id",
      view: { hostId: "host-1", kind: "presentation",
        target: { recordRef: "ohara://report/r1", revision: "7" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:01.000Z", operationId: "op-2" }).snapshot;
    expect(again.views.filter((view) => view.target.recordRef === "ohara://report/r1")).toHaveLength(1);

    // A different revision of the same report is a different view, not the same one retargeted.
    const otherRevision = openView(opened, {
      kind: "open", viewId: "view-report-r8",
      view: { hostId: "host-1", kind: "presentation",
        target: { recordRef: "ohara://report/r1", revision: "8" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:00:02.000Z", operationId: "op-3" }).snapshot;
    expect(otherRevision.views.filter((view) => view.target.recordRef === "ohara://report/r1")).toHaveLength(2);
  });
});
