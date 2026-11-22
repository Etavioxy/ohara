/**
 * What activating a notification does.
 *
 * `docs/desktop-app.md` §Notifications: "Activating a notification focuses the window and opens the
 * session it names. A notification whose session has since been archived still opens it; the
 * notification is a pointer to a session, not a copy of its state."
 *
 * The decision is separated from the click listener for the same reason every other rule in this
 * directory is separated from Electron: a callback registered inside `new Notification(...)` is a
 * rule no test can reach.
 *
 * Two things a naive version gets wrong, and both are in the contract's second sentence:
 *
 * - it looks the session up in whatever list currently exists, so a session archived after the
 *   notification was raised — the case the sentence names — silently opens nothing;
 * - it carries the notification's `body` into the window, but that describes a state that may be
 *   minutes old. The request is a pointer, so only the identity travels.
 */

import type { NotificationRequest } from "./notifications.js";

/** The window operation an activation asks for. */
export interface ActivationWindow {
  focusWindow: true;
  /**
   * The session to open, by identity only.
   *
   * Absent when the session could not be opened — the window is focused either way, because the
   * click has to land somewhere.
   */
  open?: { sessionId: string };
  /** Present when the session could not be opened, so the caller can say so. */
  refused?: true;
}

export interface ActivationInput {
  /** Opens the session by identity. Returns false when it cannot be opened at all. */
  openSession(sessionId: string): boolean;
}

/**
 * Resolves a notification activation into what the shell should do.
 *
 * `focusWindow` is always true: a notification the user clicked has to bring the window forward,
 * and a window that stays in the background because the session was deleted reads as a broken
 * click rather than as a missing session.
 *
 * The identity is taken from the request and nothing else is. Resolving against the host by id is
 * what makes an archived session still openable: it left the list, not the record.
 */
export function activationOf(request: NotificationRequest, input: ActivationInput): ActivationWindow {
  const opened = input.openSession(request.sessionId);
  return opened ? { focusWindow: true, open: { sessionId: request.sessionId } } : { focusWindow: true, refused: true };
}
