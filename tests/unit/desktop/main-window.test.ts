import { describe, expect, it } from "vitest";
import { windowOptionsFor } from "../../../desktop/src/main-window.js";

/**
 * `docs/desktop-app.md` §Process boundaries: "The renderer runs with `sandbox: true`,
 * `contextIsolation: true` and `nodeIntegration: false`."
 *
 * These are three constructor options, which is what makes them worth asserting: they live at
 * the one place a window is created, and every one of them is a boolean somebody can flip while
 * fixing an unrelated bug. A renderer with `nodeIntegration: true` can `require` anything, and
 * the narrow preload stops being the boundary.
 */
describe("windowOptionsFor", () => {
  it("runs the renderer sandboxed, isolated, without Node", () => {
    const options = windowOptionsFor({ preloadPath: "/app/preload.cjs" });

    expect(options.webPreferences.sandbox).toBe(true);
    expect(options.webPreferences.contextIsolation).toBe(true);
    expect(options.webPreferences.nodeIntegration).toBe(false);
  });

  it("uses the preload it is given", () => {
    expect(windowOptionsFor({ preloadPath: "/app/preload.cjs" }).webPreferences.preload).toBe("/app/preload.cjs");
  });

  it("does not enable a preference that widens the renderer", () => {
    // `nodeIntegrationInWorker`, `webSecurity: false` and `allowRunningInsecureContent` each undo
    // part of the boundary in a way that looks like a local fix. None of them is set at all.
    const preferences = windowOptionsFor({ preloadPath: "/p.cjs" }).webPreferences as Record<string, unknown>;

    expect(preferences["webSecurity"]).toBeUndefined();
    expect(preferences["nodeIntegrationInWorker"]).toBeUndefined();
    expect(preferences["allowRunningInsecureContent"]).toBeUndefined();
  });

  it("shows the window only once it has something to draw", () => {
    // A window that paints before its content loads flashes the empty shell, which on a dark
    // theme is a black rectangle appearing over whatever the user was doing.
    expect(windowOptionsFor({ preloadPath: "/p.cjs" }).show).toBe(false);
  });

  it("applies restored bounds when it has them, and a default size when it does not", () => {
    const placed = windowOptionsFor({
      preloadPath: "/p.cjs",
      bounds: { x: 100, y: 50, width: 1280, height: 800 },
    });

    expect({ x: placed.x, y: placed.y, width: placed.width, height: placed.height }).toEqual({
      x: 100,
      y: 50,
      width: 1280,
      height: 800,
    });
    // The default size exactly, not "a positive number": the assertion used to check only
    // `> 0`, so any wrong default passed it.
    const defaults = windowOptionsFor({ preloadPath: "/p.cjs" });
    expect({ width: defaults.width, height: defaults.height }).toEqual({ width: 1280, height: 800 });
    expect(defaults.x).toBeUndefined();
    expect(defaults.y).toBeUndefined();
  });
});
