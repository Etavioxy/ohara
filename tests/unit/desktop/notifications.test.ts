import { describe, expect, it } from "vitest";
import { notificationFor } from "../../../desktop/src/notifications.js";

/**
 * `docs/desktop-app.md` §Notifications.
 *
 * The rules that matter are the ones about what a notification may say and when it may appear.
 * A notification is drawn on a lock screen and kept in a notification centre, so it is public
 * whether or not the user chose to be in public; and a window the user is already reading does
 * not need the operating system to repeat it.
 */
describe("notificationFor", () => {
  const waiting = { sessionId: "session-1", title: "Daily plan", kind: "waiting" as const };

  it("raises nothing while the window has focus", () => {
    // The user is looking at the session; the operating system would be repeating it.
    expect(notificationFor(waiting, { windowFocused: true, disabled: [] })).toBeUndefined();
  });

  it("raises a notification when the window is not focused", () => {
    expect(notificationFor(waiting, { windowFocused: false, disabled: [] })).toEqual({
      kind: "waiting",
      sessionId: "session-1",
      title: "Daily plan",
      body: expect.stringContaining("Daily plan"),
    });
  });

  it("names the session and the outcome, and carries no message content", () => {
    // "The body carries the session name and the outcome, never the content of a message, a
    // report or a draft." A body built from the last message would put a draft on a lock
    // screen; the title alone cannot say what happened, so the outcome is spelled there too.
    const raised = notificationFor(waiting, { windowFocused: false, disabled: [] });

    expect(raised?.body).not.toMatch(/prompt|draft|content/i);
    expect(raised?.body).toMatch(/wait/i);
  });

  it("uses a body that says what each kind means", () => {
    // The exact words, not merely three distinct strings: distinctness was satisfied by any three
    // arbitrary bodies, so the assertion did not check the vocabulary it was named for.
    const bodies = (["completed", "failed", "waiting"] as const).map(
      (kind) => notificationFor({ ...waiting, kind }, { windowFocused: false, disabled: [] })?.body,
    );

    expect(bodies).toEqual([
      "Daily plan finished",
      "Daily plan failed",
      "Daily plan is waiting for your input",
    ]);
  });

  it("respects a disabled kind and raises the others", () => {
    // "Notifications are a client preference and can be disabled per kind."
    expect(notificationFor(waiting, { windowFocused: false, disabled: ["waiting"] })).toBeUndefined();
    expect(notificationFor({ ...waiting, kind: "failed" }, { windowFocused: false, disabled: ["waiting"] })).toEqual(
      expect.objectContaining({ kind: "failed" }),
    );
  });

  it("is a pointer to a session, not a copy of its state", () => {
    // The notification carries the session's identity so activating it can open that session;
    // state that changes after the notification is raised is not carried in it.
    const raised = notificationFor(waiting, { windowFocused: false, disabled: [] });

    expect(Object.keys(raised ?? {}).sort()).toEqual(["body", "kind", "sessionId", "title"]);
  });
});
