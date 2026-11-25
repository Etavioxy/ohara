import { describe, expect, it } from "vitest";
import { buildBridge } from "../../../desktop/src/bridge.js";

/**
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else."
 *
 * This is the assembly: it takes the four things the shell can actually do — open a URL, pick
 * files, publish a notification, manage windows — and returns the bridge object a preload
 * exposes. Before this, those rules had no caller: `assertBridgeSurface` compared a hand-written
 * literal, which proves the contract's shape exists and nothing about what the shell exposes.
 *
 * Each operation is now wired to the module that owns its rule, so the rule cannot be bypassed by
 * an assembly that calls `shell.openExternal` directly.
 */
describe("buildBridge", () => {
  const noop = async (): Promise<void> => undefined;
  const opened: string[] = [];
  const dependencies = {
    shell: { openExternal: async (url: string): Promise<void> => void opened.push(url) },
    pickOpen: async (): Promise<string[]> => [],
    publishNotification: noop,
    windows: {
      openView: async (): Promise<string> => "window-1",
      focus: noop,
      close: noop,
    },
    viewState: {
      read: async (): Promise<unknown> => undefined,
      write: noop,
    },
    host: {
      discover: async (): Promise<{ origin: string; instanceId: string } | null> => null,
      start: async (): Promise<{ origin: string; instanceId: string }> => ({ origin: "o", instanceId: "i" }),
      ownedLifecycle: async (): Promise<"owned" | "attached" | "none"> => "attached",
    },
  };

  it("exposes exactly the contract's operations", async () => {
    // The point of the assembly is that the surface is derived from what it wires, not typed
    // out beside it: `assertBridgeSurface` is the contract, and this is the object.
    const { assertBridgeSurface } = await import("../../../desktop/src/bridge-surface.js");
    expect(() => assertBridgeSurface(buildBridge(dependencies) as unknown as Record<string, unknown>)).not.toThrow();
  });

  it("routes external opening through the scheme check", async () => {
    // A bridge that called `shell.openExternal` itself would expose the machine while the
    // checked function sat next to it unused — the failure mode this assembly exists to prevent.
    const bridge = buildBridge(dependencies);

    await expect(bridge.external.open("file:///etc/passwd")).rejects.toThrow();
  });

  it("passes an allowed URL to the shell", async () => {
    opened.length = 0;
    const bridge = buildBridge(dependencies);

    await bridge.external.open("https://example.test");
    // Normalized by `URL`, which is what makes the check parse rather than prefix-match: an
    // origin with no path is the same origin as one with `/`.
    expect(opened).toEqual(["https://example.test/"]);
  });

  it("carries view state through without inspecting it", async () => {
    // `viewState` is a scope-keyed store, not a view model: the bridge must not learn the shape
    // of what it stores, or it becomes the second view model §Preload capabilities forbids.
    const written: unknown[] = [];
    const bridge = buildBridge({
      ...dependencies,
      viewState: { read: async () => undefined, write: async (_scope, value) => void written.push(value) },
    });

    await bridge.viewState.write("layout", { tabs: [] });
    expect(written).toEqual([{ tabs: [] }]);
  });

  it("passes the view intent to the window manager unchanged", async () => {
    const received: unknown[] = [];
    const bridge = buildBridge({
      ...dependencies,
      windows: { openView: async (intent) => void received.push(intent) as unknown as string, focus: noop, close: noop },
    });

    const intent = { kind: "open" as const, view: { kind: "run" as const, recordRef: "ohara://run/1" } };
    await bridge.window.openView(intent);
    expect(received).toEqual([intent]);
  });

  it("refuses an intent that is not an open", async () => {
    const bridge = buildBridge(dependencies);

    await expect(bridge.window.openView({ kind: "close", viewId: "v1" } as never)).rejects.toThrow(/open/);
  });

  it("reports a discovered host or null, never a fabricated one", async () => {
    const bridge = buildBridge(dependencies);

    expect(await bridge.host.discover()).toBeNull();
  });
});
