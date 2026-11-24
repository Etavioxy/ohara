/**
 * The identity a Pi session file carries.
 *
 * `docs/pi-integration.md` §Construction: the host opens "the deliberately selected file with
 * `SessionManager.open`, never an implicit most-recent session", and a Pi session file's header names
 * the session it is. Reading that identity is Pi-specific API knowledge, so it lives here rather than
 * in the command layer that needs the answer.
 */

import { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * The session id the file at `sessionFile` names, or `""` when it cannot be read.
 *
 * A branch is a session file, and its header names the session it is; reusing the source session's id
 * instead would make two generations share one identity, so every event, cursor and native entry would
 * be ambiguous between them. An empty answer means the file did not read. The file was just written by
 * the branch constructor, so that is a corrupt file rather than a stale path, and this reports it
 * rather than guessing an identity the file does not carry.
 */
export function sessionFileIdentity(sessionFile: string): string {
  try {
    return SessionManager.open(sessionFile).getSessionId();
  } catch {
    return "";
  }
}
