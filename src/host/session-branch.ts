/**
 * Builds the native session branch a resume or fork starts from.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "The host resolves the retained native
 * snapshot and uses its SessionManager's `createBranchedSession(resumeEntryId)`."
 *
 * The native index is the only thing that maps `(sessionId, entryId)` to a file on
 * disk, so it is the only way to find the manager to branch from. Everything that can
 * go wrong — an unrecorded entry, a file that has since been removed, a file the SDK
 * refuses — answers `undefined`, because that is the answer "this checkpoint cannot
 * be resumed" and the caller already has a refusal for it. Throwing instead would push
 * an SDK error through the control path and report it as an internal failure.
 */

import { existsSync } from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExecutionStore } from "../storage/execution-store.js";

/** The constructor `CheckpointService` takes. */
export type SessionBranchConstructor = (sessionId: string, resumeEntryId: string) => string | undefined;

export function buildSessionBranchConstructor(store: ExecutionStore): SessionBranchConstructor {
  return (sessionId, resumeEntryId) => {
    const entry = store.readNativeEntries(sessionId).find((candidate) => candidate.entryId === resumeEntryId);
    if (entry === undefined) return undefined;
    if (!existsSync(entry.sessionLocator)) return undefined;
    try {
      // Opened rather than constructed: `createBranchedSession` needs the file's
      // entries in memory, and opening is also what proves the file is readable
      // before a generation is published against it.
      const manager = SessionManager.open(entry.sessionLocator, undefined, undefined);
      // The entry has to be one this file actually holds. A checkpoint that names an
      // entry from another session would otherwise branch this file at whatever
      // happened to match, which is a different conversation.
      if (!manager.getEntries().some((candidate) => candidate.id === resumeEntryId)) return undefined;
      return manager.createBranchedSession(resumeEntryId);
    } catch {
      return undefined;
    }
  };
}
