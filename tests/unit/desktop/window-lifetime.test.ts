import { describe, expect, it } from "vitest";
import { keepWorkspaceAlive } from "../../../desktop/src/window-lifetime.js";

/**
 * `docs/desktop-app.md` §System tray: "Closing the main window neither stops execution nor quits
 * the application." §Host discovery and ownership repeats it in the table: for both `owned` and
 * `attached`, "closing the window" is "execution continues".
 *
 * The packaged build did neither. Nothing registered a `window-all-closed` handler, so Electron's
 * default ran and closed the whole application — which the scenario found by closing the window
 * and watching the process count drop to zero while the host kept running. The rule was in the
 * document and the surface was built to read it; the entry point registered nothing.
 *
 * So these cases drive the seam the entry point uses: a window that reports `close` and an
 * application that reports `activate` and `before-quit`. They assert the effects on those surfaces,
 * because that is where the behaviour lives — a check that read a handler's source would pass for a
 * handler that was never registered. Whether an explicit quit exists at all is not among them: that
 * is a fact about the shell's menu, and a `quit` input here once stood in for it while nothing
 * called it.
 */
describe("keepWorkspaceAlive", () => {
  function harness() {
    const calls: string[] = [];
    const windowListeners = new Map<string, (event: { preventDefault(): void }) => void>();
    const appListeners = new Map<string, () => void>();
    const window = {
      on: (event: string, listener: (payload: { preventDefault(): void }) => void): void => {
        windowListeners.set(event, listener);
      },
      hide: (): void => void calls.push("hide"),
      show: (): void => void calls.push("show"),
    };
    const app = {
      on: (event: string, listener: () => void): void => {
        appListeners.set(event, listener);
      },
    };
    keepWorkspaceAlive({ app, window });
    return { calls, windowListeners, appListeners };
  }

  it("keeps the application running when the last window closes", () => {
    const { calls, windowListeners } = harness();
    let prevented = false;

    windowListeners.get("close")?.({ preventDefault: () => (prevented = true) });

    // The window closes, so the default has to be prevented: Electron destroys a window whose
    // `close` nobody intervenes in, and a destroyed window cannot be shown again.
    expect(prevented).toBe(true);
    expect(calls).toContain("hide");
  });

  it("brings the same window back when the application is activated", () => {
    const { calls, windowListeners, appListeners } = harness();

    windowListeners.get("close")?.({ preventDefault: () => undefined });
    calls.length = 0;
    appListeners.get("activate")?.();

    // §System tray: "When the tray is unavailable, the same entries remain reachable in the main
    // window." A hidden window with no way back is the same loss as a quit, one step later.
    expect(calls).toEqual(["show"]);
  });

  it("does not create a second window to come back", () => {
    // One window, one set of registered IPC channels: `ipcMain.handle` throws on a channel
    // registered twice, so a shell that rebuilt its window on activation would refuse to start
    // the bridge on the second one rather than showing anything.
    const { appListeners } = harness();

    expect([...appListeners.keys()].sort()).toEqual(["activate", "before-quit"]);
  });

  it("lets a quit close the window it just hid", () => {
    // Quitting closes the windows on the way out. A `close` handler that hid unconditionally would
    // cancel that too, so the window would reappear and the application would never end — the
    // opposite failure to the one this module was written for, and the one a check for "close
    // prevents the default" cannot see.
    const { calls, windowListeners, appListeners } = harness();

    appListeners.get("before-quit")?.();
    let prevented = false;
    windowListeners.get("close")?.({ preventDefault: () => (prevented = true) });

    expect(prevented).toBe(false);
    expect(calls).not.toContain("hide");
  });
});
