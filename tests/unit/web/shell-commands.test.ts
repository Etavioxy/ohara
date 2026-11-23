import { describe, expect, it } from "vitest";
import { matchShellCommand, type ShellCommand } from "../../../app/link/view-model.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import { applyIntent, emptyWorkspace, openView } from "../../../app/link/workspace.js";
import { focusedRegion } from "../../../app/link/view-model.js";

it("offers only the history directions available to the active tab", () => {
  const initial = emptyWorkspace("profile");
  const context = { at: "2026-01-02T09:00:00.000Z", operationId: "open-run" };
  const { snapshot } = openView(initial, {
    kind: "open", viewId: "run", placement: "current",
    view: { kind: "run", hostId: "host", target: { recordRef: "ohara://execution/run" }, viewState: {} },
  }, context);
  const store = new InMemoryProjectionStore();
  const active = (workspace: typeof initial) => focusedRegion(
    deriveViewModel(store.state(), viewInputs({ workspace })).layout,
  )?.views[0];

  expect(active(snapshot)?.navigation).toEqual({ back: true, forward: false });
  const restored = applyIntent(snapshot, { kind: "navigate", viewId: "view-home", direction: "back" }, context);
  expect(active(restored.snapshot)?.navigation).toEqual({ back: false, forward: true });
});

function command(shortcut: string): ShellCommand {
  return { id: "x", label: "X", shortcut, enabled: true };
}

/** The subset of a keyboard event the matcher reads. */
function press(key: string, modifiers: { mod?: boolean; shift?: boolean } = {}): {
  key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean;
} {
  return {
    key,
    metaKey: modifiers.mod === true,
    ctrlKey: false,
    shiftKey: modifiers.shift === true,
    altKey: false,
  };
}

function ctrl(key: string, modifiers: { shift?: boolean } = {}): {
  key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean;
} {
  return { ...press(key, modifiers), ctrlKey: true };
}

describe("shortcut matching", () => {
  it("matches a modifier shortcut on either platform's modifier key", () => {
    // The design system spells the platform modifier `Mod`; a shell that matched
    // only one of the two keys would ignore the other platform's users.
    expect(matchShellCommand([command("Mod+T")], press("t", { mod: true }))?.shortcut).toBe("Mod+T");
    expect(matchShellCommand([command("Mod+T")], ctrl("t"))?.shortcut).toBe("Mod+T");
  });

  it("does not match a bare key when the shortcut names a modifier", () => {
    expect(matchShellCommand([command("Mod+T")], press("t"))).toBeUndefined();
  });

  it("does not match a modifier shortcut when only the bare key is pressed", () => {
    expect(matchShellCommand([command("Escape")], press("Escape", { mod: true }))).toBeUndefined();
  });

  it("matches a letter shortcut regardless of the shift state the keyboard reports", () => {
    // A capital letter is what the browser reports when shift is held, and a
    // shortcut spelled `Mod+K` must still fire.
    expect(matchShellCommand([command("Mod+K")], press("K", { mod: true, shift: true }))?.shortcut).toBe("Mod+K");
  });

  it("matches a punctuation shortcut by its literal character", () => {
    expect(matchShellCommand([command("Mod+\\")], press("\\", { mod: true }))?.shortcut).toBe("Mod+\\");
    expect(matchShellCommand([command("Mod+]")], press("]", { mod: true }))?.shortcut).toBe("Mod+]");
  });

  it("returns the command rather than a boolean, so the caller can read enabled state", () => {
    const disabled: ShellCommand = { id: "y", label: "Y", shortcut: "Mod+Y", enabled: false };

    expect(matchShellCommand([disabled], press("y", { mod: true }))).toEqual(disabled);
  });

  it("matches nothing when no command declares the key", () => {
    expect(matchShellCommand([command("Mod+T")], press("z", { mod: true }))).toBeUndefined();
  });

  it("matches a shifted punctuation shortcut by its physical key", () => {
    // A browser reports `Shift+\\` as `key === "|"`, so a declaration matched
    // against `key` alone is unreachable in a real window. The event below is what
    // the browser sends, not what the declaration spells.
    const split = command("Mod+Shift+\\");
    const event = { key: "|", code: "Backslash", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false };

    expect(matchShellCommand([split], event)?.id).toBe(split.id);
  });

  it("does not fire a punctuation shortcut from a different physical key", () => {
    // Matching by `code` must not become "any key with the right modifiers".
    const split = command("Mod+Shift+\\");
    const event = { key: "|", code: "Backslash2", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false };

    expect(matchShellCommand([split], event)).toBeUndefined();
  });

  it("agrees with the table the view model derives", () => {
    // The shell matches against the derived list, so every declared shortcut has
    // to be matchable by the same spelling the palette shows. The event is built
    // from the shortcut's own spelling, so a declaration the matcher cannot read
    // is caught here rather than shipped as an unreachable binding.
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot", runId: "r", cursor: "c",
      state: { executions: [{ id: "r", role: "main", generation: "1", state: "running", revision: 1 }], checkpoints: [] },
    });
    const { commands } = deriveViewModel(store.state(), viewInputs());

    for (const entry of commands) {
      // A palette-only command declares no chord, so it is matched by nothing: the loop covers the
      // declared chords, and a command without one has no key to build an event from.
      if (entry.shortcut === undefined) continue;
      const parts = entry.shortcut.split("+");
      const key = parts.pop()!;
      const event = {
        key,
        metaKey: parts.includes("Mod"),
        ctrlKey: false,
        shiftKey: parts.includes("Shift"),
        altKey: parts.includes("Alt"),
      };
      expect(matchShellCommand(commands, event)?.id, `${entry.shortcut} is not matchable`).toBe(entry.id);
    }
  });
});
