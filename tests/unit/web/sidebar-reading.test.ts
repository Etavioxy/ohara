import { describe, expect, it } from "vitest";
import { deriveViewModel, type ViewInputs } from "../../../app/link/view-model.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { emptyWorkspace } from "../../../app/link/workspace.js";
import { viewInputs } from "../../support/view-inputs.js";

/**
 * The Index reading's grouping and expansion, read through the derived sidebar.
 *
 * `docs/app-workspace.md` §Workspace sidebar makes expansion per-window device state: "A window
 * without them starts in `index`, with an empty filter and nothing expanded", and the intent stores
 * the groups that *are* expanded — `expandedSessionGroups` — with `set_session_group_expanded`
 * adding and removing one identity. So an unrecorded group is collapsed, and a recorded one is open.
 *
 * `docs/app-experience.md` §Sidebar is the behaviour that follows: "Expanding or collapsing a group
 * does not open a session", and a source Run's Forks and Chats "nest under their actual source Run".
 */

const SOURCE = "run-1";
const CHAT = "chat-1";

/** A host page holding one source Run and one released Fork that nests under it. */
function page(): ViewInputs["sessionQueries"] {
  return {
    index: {
      kind: "ready",
      rows: [
        {
          executionId: SOURCE, startedAt: "2026-02-10T09:00:00.000Z", firstTaskSummary: "Survey the index formats",
          role: "main",
        },
        {
          executionId: CHAT, parentId: SOURCE, startedAt: "2026-02-10T09:30:00.000Z",
          firstTaskSummary: "A smaller plan", role: "fork", direction: "release_task",
        },
      ],
    },
    "session-search": { kind: "idle" },
  };
}

function sidebar(recorded?: string[]) {
  const base = emptyWorkspace("profile");
  const workspace = recorded === undefined
    ? base
    : { ...base, windows: base.windows.map((window) => ({ ...window, expandedSessionGroups: recorded })) };
  const derived = deriveViewModel(new InMemoryProjectionStore().state(),
    viewInputs({ sessionQueries: page(), workspace, hostId: "host-test" }));
  return derived.sidebar;
}

describe("the Index reading", () => {
  it("starts with every group collapsed when the window has recorded no expansion", () => {
    const group = sidebar().sessions[0];
    expect(group, "the page produced no group to read").toBeDefined();
    expect("forks" in group! && group!.forks.length).toBe(1);
    // Collapsed, not hidden: the Fork is still a member of the group, so a reader who expands it
    // reaches the row without the list being re-read.
    expect("expanded" in group! && group!.expanded, "a window with nothing recorded opened a group").toBe(false);
  });

  it("shows a group open exactly when the window recorded that group as expanded", () => {
    // The intent stores the expanded ones, so this is the state a reader who pressed the row
    // produced: `set_session_group_expanded` with `expanded: true` adds the identity.
    const group = sidebar([SOURCE]).sessions[0];
    expect("expanded" in group! && group!.expanded, "a recorded expansion did not open the group").toBe(true);
  });

  it("closes a group again when the reader collapses it", () => {
    // Collapsing removes the identity, so the derivation has to read the absence as closed —
    // otherwise the disclosure reports one state and renders another, and the row cannot be closed.
    const before = sidebar([SOURCE]).sessions[0];
    expect("expanded" in before! && before!.expanded).toBe(true);

    const after = sidebar([]).sessions[0];
    expect("expanded" in after! && after!.expanded, "collapsing the group left it open").toBe(false);
  });
});

describe("a continuation in flight", () => {
  it("keeps the rows already shown on screen instead of reporting the list as loading", () => {
    // `docs/app-experience.md` §Sidebar: "**Show earlier** appends an older page in place, preserving
    // visible rows, expansion, focus and the active tab." A state that reads as `loading` replaces the
    // rows with a placeholder, so pressing Show earlier empties the list and refills it — the visible
    // rows are not preserved, and the reader watches their sessions disappear.
    const base = emptyWorkspace("profile");
    const derived = deriveViewModel(new InMemoryProjectionStore().state(), viewInputs({
      sessionQueries: {
        index: { kind: "loading", rows: [
          { executionId: "run-a", role: "main", startedAt: "2026-02-10T09:00:00.000Z", firstTaskSummary: "Survey" },
        ] },
        "session-search": { kind: "idle" },
      },
      workspace: base,
      hostId: "host-test",
    }));

    expect(derived.sidebar.sessions.length, "the rows already shown were dropped").toBe(1);
    // Partial coverage, not a complete list: the page in flight is expected to add to it.
    expect(derived.sidebar.sessionState).toBe("partial");
    expect(derived.sidebar.earlier).toBe("loading");
  });

  it("still reports a first page with nothing to show as loading", () => {
    const derived = deriveViewModel(new InMemoryProjectionStore().state(), viewInputs({
      sessionQueries: { index: { kind: "loading", rows: [] }, "session-search": { kind: "idle" } },
      workspace: emptyWorkspace("profile"),
      hostId: "host-test",
    }));

    expect(derived.sidebar.sessions).toEqual([]);
    expect(derived.sidebar.sessionState).toBe("loading");
  });
});
