import { describe, expect, it } from "vitest";
import { assembleShell } from "../../../desktop/src/shell.js";
import type { MainWindowOptions } from "../../../desktop/src/main-window.js";

/**
 * What the bridge reports about a host that is not there.
 *
 * `docs/desktop-app.md` §Host discovery and ownership has two rows, `owned` and `attached`, and
 * §Preload capabilities types the answer as `"owned" | "attached"`. A third state — no host at all — is
 * not one of them, so a shell that found none has to report something, and the two candidate answers are
 * not equivalent: `attached` says "already running; this application is attached", which
 * `docs/product-experience/host-connection.md` §Host Ownership and Stopping puts in the window as text
 * about a host that exists.
 *
 * `attached` is the answer that claims nothing about ownership: this application did not start a host it
 * cannot find, and `offeredStop` is false for it, which is the same conclusion for the same reason.
 */
describe("a shell that found no host", () => {
  function shellWith(ownership: "owned" | "attached" | "none" | undefined) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const electron = {
      ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => void handlers.set(channel, handler) },
      createWindow: () => ({ load: async () => undefined, show: () => undefined, isFocused: () => false }),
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
    };
    return assembleShell({
      electron,
      runtime,
      preloadPath: "/app/preload.js",
      workspaceUrl: "app://ohara/index.html",
      ...(ownership === undefined ? {} : { ownership }),
    }).then((shell) => ({ shell, handlers }));
  }

  it("reports owned only for a host this application started", async () => {
    const owned = await shellWith("owned");
    await expect(owned.shell.bridge.host.ownedLifecycle()).resolves.toBe("owned");
  });

  it("reports attached when another client's host was found", async () => {
    const attached = await shellWith("attached");
    await expect(attached.shell.bridge.host.ownedLifecycle()).resolves.toBe("attached");
  });

  it("never reports owned when nothing was found or started", async () => {
    // The dangerous answer is `owned`: `offeredStop` becomes true, and the window offers to stop a host
    // that does not exist. `attached` is wrong in the other direction — it says a host is running — but
    // it is the one whose consequence (a stop action that is not offered) is safe.
    const none = await shellWith("none");
    await expect(none.shell.bridge.host.ownedLifecycle()).resolves.toBe("attached");
  });
});
