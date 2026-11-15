/**
 * The command palette's filter.
 *
 * Two rules, both of which the component reads rather than restates:
 *
 * - what the list shows is the commands matching the query by label or by
 *   shortcut, so a reader who knows the key can find the entry by typing it;
 * - the query is cleared when the palette opens, and only then.
 *
 * The second rule is here because it is the one that is easy to write as "clear
 * while open": a component that reads the query in the effect that writes it
 * re-runs on every keystroke and wipes what the reader typed. Naming the rule as
 * a function of two booleans is what makes that mistake testable without a
 * browser.
 */

import type { ShellCommand } from "../link/view-model.ts";

/** The commands a query selects, by label or by the shortcut the reader knows. */
export function filterCommands(commands: readonly ShellCommand[], query: string): ShellCommand[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...commands];
  return commands.filter((command) =>
    command.label.toLowerCase().includes(needle) || command.shortcut.toLowerCase().includes(needle));
}

/**
 * The query once the palette's visibility changes.
 *
 * A query survives while the palette stays open — that is what typing is — and
 * it starts empty on the transition from closed to open, so a reader who comes
 * back to the palette is not searching for last time's word.
 */
export function queryOnOpenChange(wasOpen: boolean, open: boolean, query: string): string {
  return open && !wasOpen ? "" : query;
}
