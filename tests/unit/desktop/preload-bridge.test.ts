import { describe, expect, it } from "vitest";
import { buildPreloadBridge } from "../../../desktop/src/preload-bridge.js";
import { BRIDGE_SURFACE } from "../../../desktop/src/bridge-surface.js";

/**
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else." §Verification: "A renderer test asserts that the bridge surface matches the
 * interface above and that no other channel is exposed."
 *
 * The preload is the renderer's only door. It is written as a table from operation name to
 * `ipcRenderer.invoke` argument list, so the surface is data rather than a hand-written object —
 * an object literal can gain a method in a merge, while a table cannot gain a row without the
 * count changing.
 */
describe("buildPreloadBridge", () => {
  function harness() {
    const invoked: { channel: string; args: unknown[] }[] = [];
    return {
      invoked,
      ipcRenderer: {
        invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
          invoked.push({ channel, args });
          return null;
        },
      },
    };
  }

  it("exposes exactly the contract's operations", async () => {
    const { ipcRenderer } = harness();
    const { assertBridgeSurface } = await import("../../../desktop/src/bridge-surface.js");
    const bridge = buildPreloadBridge(ipcRenderer);

    expect(() => assertBridgeSurface(bridge as unknown as Record<string, unknown>)).not.toThrow();
  });

  it("invokes one channel per operation, on every call", async () => {
    const { invoked, ipcRenderer } = harness();
    const bridge = buildPreloadBridge(ipcRenderer);

    await bridge.viewState.read("layout");
    await bridge.external.open("https://example.test");

    expect(invoked.map((call) => call.channel)).toEqual(["viewState.read", "external.open"]);
  });

  it("forwards the arguments in the contract's order", async () => {
    // The main-process handler receives what this sends. An argument list that disagrees with the
    // handler's signature is a silently wrong result, not a type error, because the boundary is
    // untyped at runtime.
    const { invoked, ipcRenderer } = harness();
    const bridge = buildPreloadBridge(ipcRenderer);

    await bridge.viewState.write("layout", { tabs: [] });
    await bridge.window.focus("window-1");
    await bridge.files.pickOpen({ extensions: [".json"] });

    expect(invoked).toEqual([
      { channel: "viewState.write", args: ["layout", { tabs: [] }] },
      { channel: "window.focus", args: ["window-1"] },
      { channel: "files.pickOpen", args: [{ extensions: [".json"] }] },
    ]);
  });

  it("exposes no channel beyond the table", () => {
    // The assertion behind "no other channel is exposed": every namespace and operation the
    // preload exposes is a row of the table, so there is nothing to hand a renderer that the
    // contract did not name.
    const { ipcRenderer } = harness();
    const bridge = buildPreloadBridge(ipcRenderer) as unknown as Record<string, Record<string, unknown>>;
    const exposed = Object.entries(bridge).flatMap(([namespace, members]) =>
      Object.keys(members).map((operation) => `${namespace}.${operation}`),
    );

    expect(exposed.sort()).toEqual([...BRIDGE_SURFACE].sort());
  });

  it("has no escape hatch onto ipcRenderer", () => {
    // The tempting addition: a `send` or a raw `invoke` so a renderer can reach a channel the
    // table does not name. That single method is the whole narrow bridge undone.
    const { ipcRenderer } = harness();
    const bridge = buildPreloadBridge(ipcRenderer) as unknown as Record<string, unknown>;

    expect(bridge["send"]).toBeUndefined();
    expect(bridge["invoke"]).toBeUndefined();
    expect(bridge["ipcRenderer"]).toBeUndefined();
    expect(Object.values(bridge).every((value) => typeof value === "object")).toBe(true);
  });

  it("propagates a refusal from the main process", async () => {
    // A refused `external.open` throws in the main process; the preload must not turn that into a
    // resolved promise, or the renderer would report the open as done.
    const bridge = buildPreloadBridge({
      invoke: async () => {
        throw new Error("external.open: refusing scheme file:");
      },
    });

    await expect(bridge.external.open("file:///etc/passwd")).rejects.toThrow(/refusing scheme/);
  });
});
