import { describe, expect, it } from "vitest";
import { assembleShell } from "../../../desktop/src/shell.js";

/**
 * What the bridge reports about a host that is not there.
 *
 * `docs/desktop-app.md` §Host discovery and ownership has three cases and keeps them apart: `owned` for a
 * host this application started, `attached` for one it found already running, and a launch that found no
 * host and started none. The third case cannot borrow either word — both are read as facts about a host:
 * `attached` says another client's host is running, and `owned` turns on the stop action for one that does
 * not exist.
 */
describe("a shell that found no host", () => {
  function shellWith(ownership: "owned" | "attached" | "none" | undefined) {
    const electron = {
      ipcMain: { handle: () => undefined },
      createWindow: () => ({
        load: async () => undefined,
        show: () => undefined,
        hide: () => undefined,
        isFocused: () => false,
        on: () => undefined,
      }),
      shell: { openExternal: async () => undefined },
      dialog: { pickFiles: async () => [] as string[] },
      notification: { show: async () => undefined },
    };
    const runtime = {
      readPublished: async () => undefined,
      leaseIsLive: async () => false,
      hello: async () => undefined,
      startHost: async () => ({ origin: "http://127.0.0.1:1", instanceId: "x" }),
      viewState: { read: async () => undefined, write: async () => undefined },
      focusWindow: async () => undefined,
      closeWindow: async () => undefined,
      stopHost: async () => false,
    };
    return assembleShell({
      electron,
      runtime,
      preloadPath: "/app/preload.js",
      workspaceUrl: "app://ohara/index.html",
      ...(ownership === undefined ? {} : { ownership }),
    });
  }

  it("reports owned for a host this application started", async () => {
    await expect((await shellWith("owned")).bridge.host.ownedLifecycle()).resolves.toBe("owned");
  });

  it("reports attached for a host another client started", async () => {
    await expect((await shellWith("attached")).bridge.host.ownedLifecycle()).resolves.toBe("attached");
  });

  it("reports none when nothing was found and nothing started", async () => {
    // The window shows neither "Started by this application" nor "Already running", because neither is true,
    // and `offeredStop` is false for it without having to reason about which word was borrowed.
    await expect((await shellWith("none")).bridge.host.ownedLifecycle()).resolves.toBe("none");
  });

  it("does not claim ownership when the caller supplied nothing", async () => {
    // An assembly that was not told is not allowed to guess: the default is the answer that entitles nothing.
    await expect((await shellWith(undefined)).bridge.host.ownedLifecycle()).resolves.toBe("none");
  });
});
