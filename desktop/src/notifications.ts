/**
 * Deciding whether an operating-system notification is raised, and what it says.
 *
 * `docs/desktop-app.md` §Notifications. Every rule here is about what leaves the application:
 * once `notifications.publish` is called the text is drawn on a lock screen and kept in a
 * notification centre, which is a public surface regardless of who is nearby.
 *
 * Deciding is separate from publishing for the same reason as the other desktop modules: the
 * rule can be read and tested without an Electron process, and a rule that is only applied
 * inside an `ipcMain` handler is a rule no test can see.
 */

/** The three things that need a user who is not looking at the window. */
export type NotificationKind = "completed" | "failed" | "waiting";

export interface NotificationRequest {
  kind: NotificationKind;
  sessionId: string;
  title: string;
  body: string;
}

/** What the shell knows at the moment of the decision. */
export interface NotificationContext {
  /** Whether the main window currently has focus. */
  windowFocused: boolean;
  /** The kinds the user turned off. */
  disabled: readonly NotificationKind[];
}

/** What happened, in the terms a notification may name. */
export interface NotificationSubject {
  sessionId: string;
  /** The session's name, which is what the notification may show. */
  title: string;
  kind: NotificationKind;
}

/**
 * The outcome, in words a lock screen may carry.
 *
 * Not the last message, not a report excerpt, not a draft line: "The body carries the session
 * name and the outcome, never the content of a message, a report or a draft." These three
 * phrases are the whole vocabulary, so there is nowhere for content to enter.
 */
const OUTCOMES: Readonly<Record<NotificationKind, string>> = {
  completed: "finished",
  failed: "failed",
  waiting: "is waiting for your input",
};

/**
 * Returns the notification to publish, or `undefined` when none should be raised.
 *
 * `undefined` is not a failure: a focused window already shows what the notification would say,
 * and a kind the user turned off is a preference rather than an error.
 */
/**
 * The body for a kind, built from the vocabulary and nothing else.
 *
 * Exported because the shell raises notifications through this function rather than through
 * `notificationFor`: `notificationFor` also decides *whether* to raise one, which needs the window's
 * focus, and the main process knows the focus at the moment of the call. What must not be
 * duplicated is the vocabulary — a shell that built its own body would be a second place for a
 * message, a report or a draft to reach a lock screen.
 */
export function notificationBody(kind: NotificationKind, title: string): string {
  return `${title} ${OUTCOMES[kind]}`;
}

export function notificationFor(
  subject: NotificationSubject,
  context: NotificationContext,
): NotificationRequest | undefined {
  // "A notification is raised only when the window is not focused. A user already reading the
  // session does not need the operating system to repeat what is on screen."
  if (context.windowFocused) return undefined;
  // "Notifications are a client preference and can be disabled per kind. Disabling them
  // changes nothing about execution; it only stops the operating system from being asked to
  // display them."
  if (context.disabled.includes(subject.kind)) return undefined;
  return {
    kind: subject.kind,
    // The identity is carried so activating the notification can open that session, including
    // one archived since: "the notification is a pointer to a session, not a copy of its state."
    sessionId: subject.sessionId,
    title: subject.title,
    body: notificationBody(subject.kind, subject.title),
  };
}
