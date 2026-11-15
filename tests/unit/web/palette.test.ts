import { describe, expect, it } from "vitest";
import { filterCommands, queryOnOpenChange } from "../../../app/render/palette.js";
import type { ShellCommand } from "../../../app/link/view-model.js";

/**
 * `docs/app-design-system.md` §Keyboard: "Every pointer action has a keyboard
 * equivalent, and every shortcut is discoverable in the command palette."
 *
 * Discoverable means findable: a reader who knows `Mod+W` types it, and a reader
 * who does not types "close". Both have to narrow the list.
 */
const commands: ShellCommand[] = [
  { id: "command-palette", label: "Open command palette", shortcut: "Mod+K", enabled: true },
  { id: "close-view", label: "Close tab", shortcut: "Mod+W", enabled: true },
  { id: "split-right", label: "Split region to the right", shortcut: "Mod+\\", enabled: false },
];

describe("the command palette's filter", () => {
  it("finds a command by the name the entry shows", () => {
    expect(filterCommands(commands, "close").map((command) => command.id)).toEqual(["close-view"]);
  });

  it("finds a command by the shortcut the reader already knows", () => {
    expect(filterCommands(commands, "Mod+W").map((command) => command.id)).toEqual(["close-view"]);
  });

  it("ignores case and surrounding space", () => {
    expect(filterCommands(commands, "  mod+\\  ").map((command) => command.id)).toEqual(["split-right"]);
  });

  it("lists every command, including the disabled ones, when nothing is typed", () => {
    // A disabled entry is information: it says the action exists and cannot act
    // here. Filtering it out would make the surface look like the shortcut is
    // missing rather than unavailable.
    expect(filterCommands(commands, "   ")).toHaveLength(commands.length);
  });

  it("keeps a query the reader typed while the palette stays open", () => {
    // The failure this rules out is the one a component makes when it clears the
    // query inside an effect that also reads it: every keystroke re-runs the
    // effect and the filter box empties itself.
    expect(queryOnOpenChange(true, true, "close")).toBe("close");
  });

  it("clears the query when the palette opens", () => {
    expect(queryOnOpenChange(false, true, "close")).toBe("");
  });

  it("keeps the query while the palette is closed, until it opens again", () => {
    // Closing is not the moment to clear: the input unmounts with the dialog and
    // clearing on the way out would be a write nothing reads.
    expect(queryOnOpenChange(true, false, "close")).toBe("close");
    expect(queryOnOpenChange(false, false, "close")).toBe("close");
  });
});
