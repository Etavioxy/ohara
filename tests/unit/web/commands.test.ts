import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import { emptyWorkspace, openView, type WorkspaceSnapshot } from "../../../app/link/workspace.js";

/**
 * The keyboard map `docs/app-design-system.md` §Keyboard declares.
 *
 * Transcribed as a literal rather than read from the module under test: an
 * expectation computed the way the code computes it can never disagree with the
 * code, so it would pass even if both dropped a shortcut.
 */
const DECLARED = [
  { id: "command-palette", shortcut: "Mod+K" },
  { id: "new-tab", shortcut: "Mod+T" },
  { id: "close-view", shortcut: "Mod+W" },
  { id: "split-right", shortcut: "Mod+\\" },
  { id: "split-down", shortcut: "Mod+Shift+\\" },
  { id: "next-region", shortcut: "Mod+]" },
  { id: "previous-region", shortcut: "Mod+[" },
  ...Array.from({ length: 9 }, (_, index) => ({ id: `select-tab-${index + 1}`, shortcut: `Mod+${index + 1}` })),
  { id: "dismiss", shortcut: "Escape" },
  // `docs/app-workspace.md` §Window controls closes the palette's set with one command per
  // destination and one for starting work; none of them declares a chord, because
  // `docs/app-design-system.md` §Keyboard declares only the chords this shell has.
  { id: "open-search" },
  { id: "open-probe" },
  { id: "open-memory" },
  { id: "open-storage" },
  { id: "open-toolset" },
  { id: "open-configuration" },
  { id: "new-run" },
] as const;

function seededStore(): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "run-1",
    cursor: "cursor-1",
    state: {
      executions: [{ id: "run-1", role: "main", generation: "1", state: "running", revision: 1 }],
      checkpoints: [],
      activeEntryRefs: [],
    },
  });
  return store;
}

function openRun(workspace: WorkspaceSnapshot): WorkspaceSnapshot {
  return openView(workspace, {
    kind: "open",
    viewId: "view-run-1",
    view: { hostId: "http://127.0.0.1:4600", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
    placement: "tab",
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
}

function splitRight(workspace: WorkspaceSnapshot): WorkspaceSnapshot {
  return openView(workspace, {
    kind: "open",
    viewId: "view-run-1-split",
    view: { hostId: "http://127.0.0.1:4600", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
    placement: "split-right",
    duplicateView: true,
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-2" }).snapshot;
}

/** A window whose last view closed: a valid arrangement, not an error. */
function emptyWindow(): WorkspaceSnapshot {
  return {
    ...emptyWorkspace("profile-1"),
    views: [],
    windows: [{ windowId: "window-1", root: { kind: "tabs", id: "group-1", viewIds: [] }, focusedGroupId: "group-1" }],
  };
}

/** A single-region arrangement, which the reader reaches by closing one column. */
function oneRegion(): WorkspaceSnapshot {
  return {
    ...emptyWorkspace("profile-1"),
    windows: [{
      windowId: "window-1",
      root: { kind: "tabs", id: "group-1", viewIds: ["view-home"], activeViewId: "view-home" },
      focusedGroupId: "group-1",
    }],
  };
}

function enabledIn(workspace: WorkspaceSnapshot, overlay?: "trajectory" | "palette", selection?: string): Map<string, boolean> {
  const view = deriveViewModel(
    seededStore().state(),
    viewInputs({ workspace, overlay, ...(selection === undefined ? {} : { selectedExecutionId: selection }) }),
  );
  return new Map(view.commands.map((command) => [command.id, command.enabled]));
}

describe("the shell's command list", () => {
  it("names every shortcut the design system declares", () => {
    const view = deriveViewModel(seededStore().state(), viewInputs({ workspace: splitRight(openRun(emptyWorkspace("profile-1"))) }));

    expect(view.commands.map((command) => ({
      id: command.id,
      ...(command.shortcut === undefined ? {} : { shortcut: command.shortcut }),
    }))).toEqual(DECLARED);
  });

  it("gives every command a label, so nothing is discoverable only by its key", () => {
    const view = deriveViewModel(seededStore().state(), viewInputs({ workspace: splitRight(openRun(emptyWorkspace("profile-1"))) }));

    for (const command of view.commands) {
      expect(command.label.trim().length, `${command.id} has no label`).toBeGreaterThan(0);
    }
  });

  it("disables the region commands when the arrangement holds one region", () => {
    // Two regions are what focus-next and focus-previous act on. Offering them
    // in a single-region arrangement presents an action that cannot happen. The
    // default composition already has two columns, so this arrangement is the
    // one the reader reaches by closing a column down to a single region.
    const enabled = enabledIn(oneRegion());

    expect(enabled.get("next-region")).toBe(false);
    expect(enabled.get("previous-region")).toBe(false);
    expect(enabled.get("split-right")).toBe(true);
  });

  it("enables the region commands in the default two-column arrangement", () => {
    // The default composition is two columns, so focus-next has somewhere to go
    // without the reader splitting anything first.
    const enabled = enabledIn(emptyWorkspace("profile-1"));

    expect(enabled.get("next-region")).toBe(true);
    expect(enabled.get("previous-region")).toBe(true);
  });

  it("enables the region commands once a second region exists", () => {
    const enabled = enabledIn(splitRight(openRun(emptyWorkspace("profile-1"))));

    expect(enabled.get("next-region")).toBe(true);
    expect(enabled.get("previous-region")).toBe(true);
  });

  it("disables the commands that act on the active view when the region holds none", () => {
    const enabled = enabledIn(emptyWindow());

    expect(enabled.get("close-view")).toBe(false);
    expect(enabled.get("split-right")).toBe(false);
    expect(enabled.get("new-tab")).toBe(true);
  });

  it("enables the dismiss command only while there is something to dismiss", () => {
    const workspace = openRun(emptyWorkspace("profile-1"));

    expect(enabledIn(workspace).get("dismiss")).toBe(false);
    // An open overlay is dismissed before a selection is cleared, so an overlay
    // alone is enough to make the command act.
    expect(enabledIn(workspace, "trajectory").get("dismiss")).toBe(true);
    expect(enabledIn(workspace, "palette").get("dismiss")).toBe(true);
  });

  it("enables dismiss for a selection the reader stated", () => {
    // `Escape` closes the topmost overlay and then clears the selection. With no
    // overlay open, the second half is the only thing the command can do, so
    // disabling it there would leave the clear-selection path unreachable by any
    // key — the handler would have a branch nothing can enter.
    const workspace = openRun(emptyWorkspace("profile-1"));

    expect(enabledIn(workspace, undefined, "run-1").get("dismiss")).toBe(true);
  });

  it("keeps dismiss disabled when the reader has stated nothing", () => {
    // The run's main execution is displayed without being chosen, so there is no
    // selection of the reader's to clear.
    const workspace = openRun(emptyWorkspace("profile-1"));

    expect(enabledIn(workspace, undefined, undefined).get("dismiss")).toBe(false);
  });

  it("keeps the palette itself always available", () => {
    // The palette is how the other shortcuts are discovered. Disabling it would
    // hide the list precisely when the shell has no active view to act on.
    expect(enabledIn(emptyWindow()).get("command-palette")).toBe(true);
  });

  it("enables a position shortcut only for a position the region holds", () => {
    // `Mod+1` … `Mod+9` select a tab by position. Offering position five to a
    // region with one tab would name a tab that does not exist.
    const enabled = enabledIn(openRun(emptyWorkspace("profile-1")));

    expect(enabled.get("select-tab-1")).toBe(true);
    expect(enabled.get("select-tab-2")).toBe(true);
    expect(enabled.get("select-tab-3")).toBe(false);
  });
});
