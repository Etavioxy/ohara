import { describe, expect, it } from "vitest";
import { assembleShell } from "../../../desktop/src/shell.js";
import type { MainWindowOptions } from "../../../desktop/src/main-window.js";

/**
 * `docs/desktop-app.md` §Process boundaries, §Preload capabilities, §Host discovery and ownership.
 *
 * This is the assembly the previous rounds kept deferring: the place where `buildBridge`,
 * `windowOptionsFor`, `discoverHost` and `registerBridgeChannels` acquire a caller. Electron is
 * not a dependency — the shell receives an object shaped like the parts of Electron it uses — so
 * the wiring can be exercised here rather than asserted by reading.
 *
 * What it proves is that the rules are *reached*. What it cannot prove is that a packaged
 * Electron process behaves the same way; that needs the packaged shell and is not claimed.
 */
describe("assembleShell", () => {
  function harness() {
    const registered = new Map<string, (...args: unknown[]) => unknown>();
    const windows: { url?: string; options: MainWindowOptions }[] = [];

    const electron = {
      ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown): void => {
          registered.set(channel, handler);
        },
      },
      createWindow: (options: MainWindowOptions) => {
        const record: { url?: string; options: MainWindowOptions } = { options };
        windows.push(record);
        return {
          load: async (url: string): Promise<void> => void (record.url = url),
          show: (): void => undefined,
          hide: (): void => undefined,
          isFocused: (): boolean => false,
          on: (): void => undefined,
        };
      },
      shell: { openExternal: async (): Promise<void> => undefined },
      dialog: { pickFiles: async (): Promise<string[]> => [] },
      notification: { show: async (): Promise<void> => undefined },
      screen: { displays: (): { id: string; workArea: { x: number; y: number; width: number; height: number } }[] => [] },
    };

    const runtime = {
      readPublished: async () => ({ origin: "http://127.0.0.1:39271", instanceId: "i1", pid: 4242 }),
      leaseIsLive: async () => true,
      hello: async () => ({ instanceId: "i1", hostId: "h1", protocol: { major: 1, minor: 0 } }),
      startHost: async () => ({ origin: "http://127.0.0.1:39272", instanceId: "i2" }),
      viewState: { read: async () => undefined, write: async () => undefined },
      focusWindow: async (): Promise<void> => undefined,
      closeWindow: async (): Promise<void> => undefined,
      stopHost: async (): Promise<boolean> => false,
    };

    return { electron, runtime, registered, windows };
  }

  it("registers every IPC channel the contract names", async () => {
    const { electron, runtime, registered } = harness();
    await assembleShell({ electron, runtime, preloadPath: "/app/preload.cjs", workspaceUrl: "app://ohara" });

    expect([...registered.keys()].sort()).toEqual(
      [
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
      ].sort(),
    );
  });

  it("does not hand the bridge to the renderer from the main process", async () => {
    // §Preload capabilities: the bridge reaches the renderer through the preload's
    // `contextBridge.exposeInMainWorld`, which runs in the preload's own process. A main process
    // that handed it over would need a channel to do it, and a channel is something any frame can
    // ask on — the door the narrow bridge closes. So this asserts the *absence* of that seam: an
    // `exposeBridge` on the shell object would be the wrong one.
    const { electron, runtime } = harness();
    const shell = await assembleShell({ electron, runtime, preloadPath: "/app/preload.cjs", workspaceUrl: "app://ohara" });

    expect((electron as unknown as Record<string, unknown>)["exposeBridge"]).toBeUndefined();
    expect(shell.bridge).toBeDefined();
  });

  it("creates the window with the security options, not with defaults", async () => {
    // The assembly is where `windowOptionsFor` stops being a value and becomes a window. If it
    // constructed the window with a literal, the option tests would still pass and the shipped
    // window would be unprotected.
    const { electron, runtime, windows } = harness();
    await assembleShell({ electron, runtime, preloadPath: "/app/preload.cjs", workspaceUrl: "app://ohara" });

    const preferences = windows[0]?.options.webPreferences;
    expect(preferences?.sandbox).toBe(true);
    expect(preferences?.contextIsolation).toBe(true);
    expect(preferences?.nodeIntegration).toBe(false);
    expect(preferences?.preload).toBe("/app/preload.cjs");
  });

  it("loads the local workspace, never a remote document", async () => {
    // §Remote hosts: "The shell does not load the remote host's HTML as its main document."
    const { electron, runtime, windows } = harness();
    await assembleShell({ electron, runtime, preloadPath: "/app/preload.cjs", workspaceUrl: "app://ohara" });

    expect(windows[0]?.url).toBe("app://ohara");
  });

  it("answers discovery through the identity-checked path", async () => {
    // Not by reading the runtime directory here: the shell must reach `discoverHost`, or the
    // identity check is a function beside the code again.
    const { electron, runtime, registered } = harness();
    const asked: string[] = [];
    await assembleShell({
      electron,
      runtime: {
        ...runtime,
        hello: async () => {
          // A mismatch, which discovery must turn into `null`.
          asked.push("attempt");
          return { instanceId: "other", hostId: "h1", protocol: { major: 1, minor: 0 } };
        },
      },
      preloadPath: "/app/preload.cjs",
      workspaceUrl: "app://ohara",
    });

    expect(await registered.get("host.discover")!()).toBeNull();
    expect(asked).toEqual(["attempt"]);
  });

  it("reports the discovered host when its identity matches", async () => {
    const { electron, runtime, registered } = harness();
    await assembleShell({ electron, runtime, preloadPath: "/app/preload.cjs", workspaceUrl: "app://ohara" });

    expect(await registered.get("host.discover")!()).toEqual({
      origin: "http://127.0.0.1:39271",
      instanceId: "i1",
    });
  });

  it("registers no channel for a page under a remote origin", async () => {
    // §Remote hosts: the shell "does not grant a remote origin desktop capabilities". This is the
    // enforcement of that sentence: not a preference the renderer is expected to honour, but an
    // absence of handlers. A remote page that guessed `external.open` would find nothing behind it.
    const { electron, runtime, registered } = harness();
    const assembled = await assembleShell({
      electron,
      runtime,
      preloadPath: "/app/preload.cjs",
      workspaceUrl: "app://ohara",
      pageOrigin: "https://remote.test",
    });

    expect(assembled.capabilities).toBe("none");
    expect([...registered.keys()]).toEqual([]);
  });

  it("registers the channels for the workspace origin", async () => {
    const { electron, runtime, registered } = harness();
    const assembled = await assembleShell({
      electron,
      runtime,
      preloadPath: "/app/preload.cjs",
      workspaceUrl: "app://ohara",
    });

    expect(assembled.capabilities).toBe("full");
    expect(registered.size).toBeGreaterThan(0);
  });

  it("treats a lookalike origin as remote", async () => {
    // Whole-origin comparison: a prefix check would grant `app://ohara.evil.test` everything.
    const { electron, runtime, registered } = harness();
    const assembled = await assembleShell({
      electron,
      runtime,
      preloadPath: "/app/preload.cjs",
      workspaceUrl: "app://ohara",
      pageOrigin: "app://ohara.evil.test",
    });

    expect(assembled.capabilities).toBe("none");
    expect(registered.size).toBe(0);
  });

  it("routes external opening through the checked path", async () => {
    const { electron, runtime, registered } = harness();
    const opened: string[] = [];
    await assembleShell({
      electron: { ...electron, shell: { openExternal: async (url: string) => void opened.push(url) } },
      runtime,
      preloadPath: "/app/preload.cjs",
      workspaceUrl: "app://ohara",
    });

    await expect(
      (registered.get("external.open") as (url: string) => Promise<void>)("file:///etc/passwd"),
    ).rejects.toThrow();
    expect(opened).toEqual([]);
  });
});
