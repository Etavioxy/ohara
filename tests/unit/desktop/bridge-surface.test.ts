import { describe, expect, it } from "vitest";
import { assertBridgeSurface, BRIDGE_SURFACE } from "../../../desktop/src/bridge-surface.js";

/**
 * `docs/desktop-app.md` §Verification: "A renderer test asserts that the bridge surface matches
 * the interface above and that no other channel is exposed."
 *
 * §Preload capabilities puts it more strongly: "The bridge exposes exactly these named
 * operations and nothing else."
 *
 * A preload is the one place in the application where an extra export is a capability, so the
 * surface is compared against the contract's list rather than described in a comment. The list
 * below is transcribed from `docs/desktop-app.md` §Preload capabilities.
 */
describe("bridge surface", () => {
  it("matches the operations the contract names", () => {
    expect(BRIDGE_SURFACE).toEqual([
      "viewState.read",
      "viewState.write",
      "window.openView",
      "window.focus",
      "window.close",
      "external.open",
      "host.discover",
      "host.start",
      "host.ownedLifecycle",
      "files.pickOpen",
      "notifications.publish",
    ]);
  });

  it("accepts a preload that exposes exactly those operations", () => {
    const preload = {
      viewState: { read: () => undefined, write: () => undefined },
      window: { openView: () => undefined, focus: () => undefined, close: () => undefined },
      external: { open: () => undefined },
      host: { discover: () => undefined, start: () => undefined, ownedLifecycle: () => undefined },
      files: { pickOpen: () => undefined },
      notifications: { publish: () => undefined },
    };

    expect(() => assertBridgeSurface(preload)).not.toThrow();
  });

  it("refuses a preload that exposes one operation more", () => {
    // The failure that matters: an added export is an added capability, and it is added by
    // someone who thought the bridge needed one more thing.
    const preload = {
      viewState: { read: () => undefined, write: () => undefined },
      window: { openView: () => undefined, focus: () => undefined, close: () => undefined },
      external: { open: () => undefined },
      host: { discover: () => undefined, start: () => undefined, ownedLifecycle: () => undefined },
      files: { pickOpen: () => undefined, write: () => undefined },
      notifications: { publish: () => undefined },
    };

    expect(() => assertBridgeSurface(preload)).toThrow(/files\.write/);
  });

  it("refuses a preload that is missing one operation", () => {
    // A missing operation is a capability the window offers and the shell cannot perform.
    const preload = {
      viewState: { read: () => undefined, write: () => undefined },
      window: { openView: () => undefined, focus: () => undefined, close: () => undefined },
      external: { open: () => undefined },
      host: { discover: () => undefined, start: () => undefined, ownedLifecycle: () => undefined },
      files: { pickOpen: () => undefined },
      notifications: {},
    };

    expect(() => assertBridgeSurface(preload)).toThrow(/notifications\.publish/);
  });

  it("refuses a top-level channel that is not in the contract", () => {
    // A whole extra namespace, which is how a shell gains a general filesystem or shell
    // bridge: not by adding a method to `files`, but by adding `fs` beside it.
    const preload = {
      viewState: { read: () => undefined, write: () => undefined },
      window: { openView: () => undefined, focus: () => undefined, close: () => undefined },
      external: { open: () => undefined },
      host: { discover: () => undefined, start: () => undefined, ownedLifecycle: () => undefined },
      files: { pickOpen: () => undefined },
      notifications: { publish: () => undefined },
      shell: { exec: () => undefined },
    };

    expect(() => assertBridgeSurface(preload)).toThrow(/shell/);
  });

  it("names everything wrong, not only the first thing", () => {
    // A preload with two mistakes gets both, so one review pass can fix them instead of
    // discovering the second after the first is fixed. Two of the same kind on purpose: a
    // report that stops after the first extra operation and after the first missing one still
    // hides the second extra.
    const preload = {
      viewState: { read: () => undefined, write: () => undefined },
      window: { openView: () => undefined, focus: () => undefined, close: () => undefined },
      external: { open: () => undefined },
      host: { discover: () => undefined, start: () => undefined, ownedLifecycle: () => undefined },
      files: { pickOpen: () => undefined, write: () => undefined, remove: () => undefined },
      notifications: { publish: () => undefined },
    };
    let message = "";
    try {
      assertBridgeSurface(preload);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("files.write");
    expect(message).toContain("files.remove");
  });

  it("names everything wrong across both directions", () => {
    const preload = { viewState: { read: () => undefined }, files: {} };
    let message = "";
    try {
      assertBridgeSurface(preload);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("viewState.write");
    expect(message).toContain("files.pickOpen");
  });
});
