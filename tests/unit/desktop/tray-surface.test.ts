import { describe, expect, it } from "vitest";
import { planTray } from "../../../desktop/src/tray-surface.js";

/**
 * `docs/desktop-app.md` §System tray: "When the tray is unavailable, the same entries remain
 * reachable in the main window, so a missing tray removes no capability."
 *
 * The sentence has a presupposition and a requirement, and only the requirement is what a test can
 * hold: a missing tray may not remove a capability. So the entries exist whether or not a tray
 * could be created, and the difference is only where they are shown.
 */
describe("planTray", () => {
  const connection = { origin: "http://127.0.0.1:39271", state: "connected" };

  it("puts the entries in the tray when a tray exists", () => {
    const plan = planTray({ connection, attention: undefined, recent: [], trayAvailable: true });

    expect(plan.tray).toBeDefined();
    expect(plan.windowFallback).toEqual([]);
  });

  it("keeps every entry reachable in the window when no tray exists", () => {
    // "so a missing tray removes no capability": the entries that would have been in the tray have
    // to appear somewhere. Returning an empty plan here was the defect — it made the fallback
    // sentence describe an intention rather than a capability.
    const plan = planTray({ connection, attention: undefined, recent: [], trayAvailable: false });

    expect(plan.tray).toBeUndefined();
    expect(plan.windowFallback.map((entry) => entry.kind)).toEqual([
      "open",
      "recent",
      "new-run",
      "connection",
      "quit",
    ]);
  });

  it("offers the same entries in both places, never a reduced set", () => {
    // A fallback that offered fewer entries than the tray would be a missing tray removing a
    // capability, one entry at a time.
    const withTray = planTray({ connection, attention: undefined, recent: [], trayAvailable: true });
    const withoutTray = planTray({ connection, attention: undefined, recent: [], trayAvailable: false });

    expect(withoutTray.windowFallback.map((entry) => entry.kind)).toEqual(withTray.tray!.map((entry) => entry.kind));
  });

  it("carries the attention row into the fallback too", () => {
    // The attention indicator is the one entry that exists only sometimes; leaving it out of the
    // fallback would lose it exactly when the user has no tray to notice it in.
    const attention = { sessionId: "s1", title: "Daily plan", reason: "failed" as const };
    const plan = planTray({ connection, attention, recent: [], trayAvailable: false });

    expect(plan.windowFallback.some((entry) => entry.kind === "attention")).toBe(true);
  });

  it("never claims a tray it could not create", () => {
    // `trayAvailable` is the shell reporting whether a tray exists, not a preference: a plan that
    // produced tray rows for a tray that was not created would leave both surfaces empty.
    expect(planTray({ connection, attention: undefined, recent: [], trayAvailable: false }).tray).toBeUndefined();
  });
});
