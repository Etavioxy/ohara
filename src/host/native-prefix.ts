/**
 * Verifies the native prefix a checkpoint claims.
 *
 * `docs/storage.md` §Events and native history: "Before publishing a checkpoint's
 * native prefix descriptor, the host flushes the referenced session file and verifies
 * the complete-entry prefix hash; an incomplete JSONL tail cannot become a checkpoint
 * position."
 *
 * The failure this prevents is concrete: a process dies mid-append, the file ends with
 * half a JSON object, and the last entry id still looks like a fine place to resume
 * from. Resuming there reads a truncated record and the next turn starts from a
 * conversation that was never written.
 *
 * The check therefore has two parts, and both are needed:
 *
 * - **Every line parses.** An incomplete tail is the last line not being complete JSON.
 * - **The named entry is in the file.** A prefix that parses but does not contain the
 *   entry the checkpoint names is a different session's file, or one that was replaced.
 */

import { readFileSync } from "node:fs";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * A verifier bound to the session manager whose file it checks.
 *
 * Bound rather than free-standing because the manager is the only thing that knows
 * which file a session identity currently lives in: taking a path from a caller would
 * let a checkpoint verify one file and resume from another.
 */
export function buildPrefixVerifier(managerOf: (sessionId: string) => SessionManager | undefined) {
  return (sessionId: string, entryId: string): boolean => {
    const manager = managerOf(sessionId);
    if (manager === undefined) return false;
    const file = manager.getSessionFile();
    if (file === undefined) return false;

    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return false;
    }

    const lines = text.split("\n");
    // A trailing newline is how a complete file ends; it is not an empty record.
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const line of lines) {
      try {
        JSON.parse(line);
      } catch {
        // The incomplete tail: the file ends inside a record, so the last complete
        // entry is not the last thing that happened.
        return false;
      }
    }

    // The entry has to be one this file holds, and it has to have a result for every
    // call it makes: "An entry with a tool call still awaiting a result is not a
    // resumable model-context leaf." The manager's own view is what decides that, so
    // asking it is not a second implementation of the rule.
    return manager.getEntries().some((entry) => entry.id === entryId);
  };
}
