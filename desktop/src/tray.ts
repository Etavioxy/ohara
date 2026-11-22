/**
 * The tray's contents, built from the same data the window reads.
 *
 * `docs/desktop-app.md` §System tray. The tray is "a shortcut surface for the actions a user
 * reaches for without opening the window, plus a small amount of monitoring. It is not a second
 * application and not a dashboard."
 *
 * That sentence is a constraint on omission, and omission is the part that erodes quietly: the
 * first version of a status surface is always small, and the next one adds a count because it
 * is available. Building the rows here, as a value, is what lets the tests above assert what is
 * *absent* — a rule that only lives inside a menu-building callback cannot be checked for what
 * it left out.
 */

/** A session as the tray may name it. */
export interface TraySession {
  sessionId: string;
  title: string;
}

/** The session states that need a user who is not looking at the window. */
export type AttentionReason = "waiting" | "failed";

export interface Attention {
  sessionId: string;
  title: string;
  reason: AttentionReason;
}

export interface TrayConnection {
  origin: string;
  state: string;
}

export type TrayEntry =
  | { kind: "open" }
  | { kind: "recent"; sessions: readonly TraySession[] }
  | { kind: "new-run" }
  | { kind: "connection"; origin: string; state: string; readOnly: true }
  | { kind: "attention"; session: TraySession; reason: AttentionReason }
  | { kind: "quit" };

export interface TrayInput {
  connection: TrayConnection;
  attention: Attention | undefined;
  /** The same entries the window lists, in the window's order. */
  recent: readonly TraySession[];
}

/**
 * Builds the tray's rows in the contract's order.
 *
 * The order is the diagram's: shortcuts, then monitoring, then quit — with the attention row
 * present only when there is something to attend to, because a row that is always there is a
 * row that stops meaning anything.
 *
 * The connection row carries `readOnly: true` as a value rather than as a comment: the row is
 * monitoring, and a caller that wanted to make it actionable would have to change a type the
 * contract fixes.
 */
export function trayEntries(input: TrayInput): TrayEntry[] {
  const entries: TrayEntry[] = [
    { kind: "open" },
    // "Recent sessions are the same list, not a separate history": the sessions are passed
    // through in the order given, so the tray cannot disagree with the window about it.
    { kind: "recent", sessions: [...input.recent] },
    { kind: "new-run" },
    { kind: "connection", ...input.connection, readOnly: true },
  ];
  if (input.attention !== undefined) {
    const { sessionId, title, reason } = input.attention;
    entries.push({ kind: "attention", session: { sessionId, title }, reason });
  }
  entries.push({ kind: "quit" });
  return entries;
}

/** A session the tray can read an attention state from. */
export interface SessionState {
  sessionId: string;
  title: string;
  state: string;
}

/**
 * Picks the one session the attention indicator names, or `undefined`.
 *
 * One session and not a count: "it names the session rather than counting", because a count
 * tells a user that something happened without telling them which thing. A failed control wins
 * over a waiting session — a session waiting for input resumes when the user types, while a
 * control that failed needs an action they cannot infer from the window alone.
 */
export function attentionOf(sessions: readonly SessionState[]): Attention | undefined {
  const failed = sessions.find((session) => session.state === "control-failed");
  if (failed !== undefined) {
    return { sessionId: failed.sessionId, title: failed.title, reason: "failed" };
  }
  const waiting = sessions.find((session) => session.state === "waiting");
  if (waiting !== undefined) {
    return { sessionId: waiting.sessionId, title: waiting.title, reason: "waiting" };
  }
  return undefined;
}
