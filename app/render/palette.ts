/**
 * The command palette's filter.
 *
 * Two rules, both of which the component reads rather than restates:
 *
 * - what the list shows is the commands matching the query by label or by
 *   shortcut, so a reader who knows the key can find the entry by typing it;
 * - the query is cleared when the palette opens, and only then.
 *
 * The second rule is a question about two booleans rather than about the query,
 * and that is the point: a component that reads the query in the effect which
 * writes it re-runs on every keystroke. Asking "does this transition clear the
 * box?" cannot touch the box, so the effect that asks it depends on the palette's
 * visibility alone.
 */

import type { ShellCommand } from "../link/view-model.ts";

/**
 * The commands a query selects, by label or by the shortcut the reader knows.
 *
 * A command with no chord is found by its label only: it has no key to type, and matching the empty
 * string would list it for every query.
 */
export function filterCommands(commands: readonly ShellCommand[], query: string): ShellCommand[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...commands];
  return commands.filter((command) =>
    command.label.toLowerCase().includes(needle)
    || (command.shortcut?.toLowerCase().includes(needle) ?? false));
}

/**
 * Whether the palette's opening edge has arrived.
 *
 * True only on the transition from closed to open, so a reader who comes back to
 * the palette is not searching for last time's word while a reader who stays in
 * it keeps what they typed.
 */
export function clearsQueryOnOpen(wasOpen: boolean, open: boolean): boolean {
  return open && !wasOpen;
}
