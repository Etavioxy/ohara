import { describe, expect, it } from "vitest";
import {
  applyIntent, emptyWorkspace, readSessionFilter,
  type WorkspaceSnapshot,
} from "../../../app/link/workspace.js";

/**
 * `docs/app-workspace.md` §Window controls: the sidebar's mode, its filter and which groups are
 * expanded are "device-local, owned by one window, saved through Workspace State, and restored with
 * that window. A window without them starts in `index`, with an empty filter and nothing expanded."
 *
 * The four intents here are shell intents: none of them opens, closes, moves or retargets a view,
 * so a test asserts the tree as well as the field it changed.
 */
const context = { at: "2026-01-02T09:00:00.000Z", operationId: "op-sidebar" };
const windowId = "window-1";

function withSidebar(overrides: Partial<WorkspaceSnapshot["windows"][number]> = {}): WorkspaceSnapshot {
  const base = emptyWorkspace("profile");
  return { ...base, windows: base.windows.map((window) => ({ ...window, ...overrides })) };
}

describe("the sidebar's per-window state", () => {
  it("starts in index with an empty filter and nothing expanded", () => {
    // An absent mode is `index`, so the row shows a selected button before the reader has chosen
    // one. Reading an absent mode as "no mode" would render three unpressed buttons and no list.
    const window = emptyWorkspace("profile").windows[0]!;

    expect(window.sidebarMode).toBeUndefined();
    expect(window.sessionFilter).toBeUndefined();
    expect(window.expandedSessionGroups).toBeUndefined();
    expect(readSessionFilter(window.sessionFilter)).toBeUndefined();
  });

  it("records the chosen mode without touching the layout", () => {
    const before = withSidebar();
    const { snapshot, operation } = applyIntent(before,
      { kind: "set_sidebar_mode", windowId, mode: "recent" }, context);

    expect(snapshot.windows[0]?.sidebarMode).toBe("recent");
    expect(snapshot.windows[0]?.root).toBe(before.windows[0]?.root);
    expect(snapshot.views).toBe(before.views);
    // A restore reads the journal, so the change has to be recorded as one.
    expect(operation?.kind).toBe("layout_change");
    expect(snapshot.revision).toBe(before.revision + 1);
  });

  it("treats choosing index on a window that never chose as no change", () => {
    // Every window starts in index, so a no-op intent that advanced the revision would journal a
    // change the reader never made — and a restore replaying it would report a difference.
    const before = withSidebar();

    const { snapshot, operation } = applyIntent(before,
      { kind: "set_sidebar_mode", windowId, mode: "index" }, context);

    expect(snapshot).toBe(before);
    expect(operation).toBeUndefined();
  });

  it("records the filter, and drops it again when it narrows nothing", () => {
    const before = withSidebar();
    const narrowed = applyIntent(before,
      { kind: "set_session_filter", windowId, filter: { text: "parser", kind: "chat" } }, context);

    expect(narrowed.snapshot.windows[0]?.sessionFilter).toEqual({ text: "parser", kind: "chat" });

    const cleared = applyIntent(narrowed.snapshot,
      { kind: "set_session_filter", windowId, filter: { text: "", kind: "any" } }, context);

    // A cleared filter is the absent one, so the snapshot does not grow a row that says "nothing
    // is narrowed" for the rest of the profile's life.
    expect(cleared.snapshot.windows[0]?.sessionFilter).toBeUndefined();
  });

  it("refuses a filter outside the closed set rather than storing it", () => {
    // The snapshot is device-local storage, which a hand-edited profile or an older build can
    // leave in a shape this one does not expect. Storing it would filter the list to nothing and
    // read as an empty list.
    const before = withSidebar();
    const { snapshot, unsupported } = applyIntent(before,
      { kind: "set_session_filter", windowId, filter: { text: "x", kind: "bogus" as never } }, context);

    expect(snapshot).toBe(before);
    expect(unsupported).toBe("set_session_filter");
    expect(readSessionFilter({ text: "x", kind: "bogus" })).toBeUndefined();
  });

  it("records and clears one group's expansion by its identity", () => {
    const before = withSidebar();

    const expanded = applyIntent(before,
      { kind: "set_session_group_expanded", windowId, groupId: "run-a", expanded: true }, context);
    expect(expanded.snapshot.windows[0]?.expandedSessionGroups).toEqual(["run-a"]);

    // A second group is added without dropping the first: expansion is a set, not a selection.
    const both = applyIntent(expanded.snapshot,
      { kind: "set_session_group_expanded", windowId, groupId: "run-b", expanded: true }, context);
    expect(both.snapshot.windows[0]?.expandedSessionGroups).toEqual(["run-a", "run-b"]);

    const collapsed = applyIntent(both.snapshot,
      { kind: "set_session_group_expanded", windowId, groupId: "run-a", expanded: false }, context);
    expect(collapsed.snapshot.windows[0]?.expandedSessionGroups).toEqual(["run-b"]);
  });

  it("reports an unknown window rather than editing another window's sidebar", () => {
    const before = withSidebar();
    const { snapshot, unsupported } = applyIntent(before,
      { kind: "set_sidebar_mode", windowId: "window-9", mode: "recent" }, context);

    expect(snapshot).toBe(before);
    expect(unsupported).toBe("unknown_window");
  });

  it("keeps each window's state apart", () => {
    // The state is owned by one window, so a second window does not inherit the first's mode —
    // otherwise two windows would report the same reader choice they never shared.
    const base = emptyWorkspace("profile");
    const twoWindows: WorkspaceSnapshot = {
      ...base,
      windows: [base.windows[0]!, { ...base.windows[0]!, windowId: "window-2" }],
    };

    const { snapshot } = applyIntent(twoWindows,
      { kind: "set_sidebar_mode", windowId: "window-2", mode: "session-search" }, context);

    expect(snapshot.windows[0]?.sidebarMode).toBeUndefined();
    expect(snapshot.windows[1]?.sidebarMode).toBe("session-search");
  });
});
