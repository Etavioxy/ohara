/**
 * The identity a Pi session file carries.
 *
 * `docs/pi-integration.md` §Session creation: the host opens "the deliberately selected file with
 * `SessionManager.open`, never an implicit most-recent session", and a Pi session file's header names
 * the session it is. Reading that identity is Pi-specific API knowledge, so it lives here rather than
 * in the command layer that needs the answer.
 */

import { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * The session id the file at `sessionFile` names, or `""` when it cannot be read.
 *
 * A branch is a session file, and its header names the session it is; reusing the source session's id
 * instead would make two generations share one identity, so every event, cursor and native entry
 * would be ambiguous between them. An empty identity is the honest answer for a file that will not
 * read — the caller records the branch as unusable rather than as a working generation — because the
 * file was just written by the branch constructor, making a failure here a corrupt file rather than a
 * stale path.
 */
export function sessionFileIdentity(sessionFile: string): string {
  try {
    return SessionManager.open(sessionFile).getSessionId();
  } catch {
    return "";
  }
}
