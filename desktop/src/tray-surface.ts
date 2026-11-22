/**
 * Where the tray's entries go when there is no tray.
 *
 * `docs/desktop-app.md` §System tray: "When the tray is unavailable, the same entries remain
 * reachable in the main window, so a missing tray removes no capability."
 *
 * `tray.ts` builds the rows; this decides which surface holds them. The two are separate because
 * the sentence is about a *capability* surviving an environment, not about a menu: a plan that
 * returned nothing when the tray was missing satisfied every test of `trayEntries` and removed
 * every shortcut at once.
 *
 * The entries are never a reduced set. At the moment there is no `Tray` construction in the shell
 * at all, so in practice the fallback is the only surface — which is why it has to be a real plan
 * rather than an intention.
 */

import { trayEntries, type Attention, type TrayConnection, type TrayEntry, type TraySession } from "./tray.js";

export interface TrayPlanInput {
  connection: TrayConnection;
  attention: Attention | undefined;
  recent: readonly TraySession[];
  /** Whether the shell could create a tray. Not a user preference. */
  trayAvailable: boolean;
}

export interface TrayPlan {
  /** The tray's rows, present only when a tray exists to show them. */
  tray?: TrayEntry[];
  /** The same rows in the window, present only when no tray exists. */
  windowFallback: TrayEntry[];
}

/**
 * Decides which surface shows the entries.
 *
 * Both surfaces are built from the same `trayEntries` call, so the fallback cannot drift from the
 * tray by being assembled separately — the failure mode of a hand-written fallback menu.
 */
export function planTray(input: TrayPlanInput): TrayPlan {
  const entries = trayEntries({ connection: input.connection, attention: input.attention, recent: input.recent });
  return input.trayAvailable ? { tray: entries, windowFallback: [] } : { windowFallback: entries };
}
