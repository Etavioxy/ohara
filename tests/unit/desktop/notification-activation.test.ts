import { describe, expect, it } from "vitest";
import { activationOf } from "../../../desktop/src/notification-activation.js";

/**
 * `docs/desktop-app.md` §Notifications: "Activating a notification focuses the window and opens
 * the session it names. A notification whose session has since been archived still opens it; the
 * notification is a pointer to a session, not a copy of its state."
 *
 * The second sentence is the one a naive implementation gets wrong: the request carries a
 * `sessionId`, and the session may have been archived — or the application may have restarted —
 * between raising the notification and the user clicking it. Looking the session up in whatever
 * list the tray currently holds would silently do nothing for exactly the case the contract
 * names.
 */
describe("activationOf", () => {
  const request = { kind: "waiting" as const, sessionId: "session-7", title: "Daily plan", body: "..." };

  it("focuses the window and opens the session the notification names", () => {
    expect(activationOf(request, { openSession: () => true })).toEqual({
      focusWindow: true,
      open: { sessionId: "session-7" },
    });
  });

  it("opens a session by identity, so one that was archived still opens", () => {
    // "A notification whose session has since been archived still opens it": the open goes to the
    // host by id, never through the active list — a list is exactly what an archive removes the
    // session from. Modelled here as two separate lookups, because a callback that accepted every
    // id would prove forwarding and nothing about the case the contract names.
    const activeList = new Set<string>(); // the session has left it
    const record = new Map([["session-7", { sessionId: "session-7" }]]); // the record remains
    const lookedUp: string[] = [];
    const activation = activationOf(request, {
      openSession: (sessionId) => {
        lookedUp.push(sessionId);
        // Resolved by identity against the record, not against the list.
        if (activeList.has(sessionId)) return true;
        return record.has(sessionId);
      },
    });

    expect(activation.open).toEqual({ sessionId: "session-7" });
    expect(lookedUp).toEqual(["session-7"]);
  });

  it("carries the identity, not the notification's copy of the state", () => {
    // "the notification is a pointer to a session, not a copy of its state": the request's `body`
    // describes a state that may be minutes old, so nothing from it is carried into the open.
    const activation = activationOf(request, { openSession: () => true });

    expect(JSON.stringify(activation)).not.toContain("Daily plan");
    expect(Object.keys(activation.open ?? {})).toEqual(["sessionId"]);
  });

  it("still focuses the window when the session cannot be opened", () => {
    // The click has to land somewhere. A window that stays in the background because the session
    // was deleted is a click that reads as broken.
    const activation = activationOf(request, { openSession: () => false });

    expect(activation.focusWindow).toBe(true);
    expect(activation.open).toBeUndefined();
  });

  it("reports a failed open rather than pretending it happened", () => {
    // The caller shows the refusal; an activation that resolved silently would leave the user
    // looking at a window that did not change.
    const activation = activationOf(request, { openSession: () => false });

    expect(activation.refused).toBe(true);
  });

  it("is a no-op open when the session opens", () => {
    expect(activationOf(request, { openSession: () => true }).refused).toBeUndefined();
  });
});
