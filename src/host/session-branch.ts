/**
 * Builds the native session branch a resume or fork starts from.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "The host resolves the retained native
 * snapshot and uses its SessionManager's `createBranchedSession(resumeEntryId)`."
 * §Session-branch construction adds what the snapshot is for: the `snapshotRef`
 * "resolves an immutable descriptor of the source session, complete-entry byte
 * length and prefix hash", and "branch construction materializes that exact
 * prefix".
 *
 * Materializing it is the part that makes this a check rather than a lookup. The
 * descriptor says how many bytes the prefix had and what they hashed to; the file
 * on disk is what the branch will actually be cut from. If the two disagree — the
 * file grew after the checkpoint, its tail was rewritten, or a different file now
 * sits at that locator — the branch would be cut from a prefix the checkpoint
 * never recorded, which is the "cut from a moving file" failure the ordering
 * requirement exists to prevent. So the descriptor is verified first, and only a
 * file that still holds exactly that prefix is branched.
 *
 * Everything that can go wrong answers `undefined`, because that is the answer
 * "this checkpoint cannot be resumed" and the caller already has a refusal for
 * it. Throwing instead would push an SDK error through the control path and
 * report it as an internal failure.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionPosition } from "../run/checkpoints.js";
import type { NativePrefixDescriptor } from "../run/checkpoint-capture.js";
import type { RecordService } from "../storage/records.js";
import type { ExecutionStore } from "../storage/execution-store.js";

/** The constructor `CheckpointService` takes. */
export type SessionBranchConstructor = (position: SessionPosition) => string | undefined | Promise<string | undefined>;

/**
 * Reads the descriptor a position's `snapshotRef` names.
 *
 * The reference is resolved through the record service, so the descriptor is subject to the
 * policy that governs the record rather than trusted because it was written by the host: a
 * snapshot taken under one execution's policy is readable only where `#isResumable` already
 * allowed it.
 */
export interface PrefixDescriptorReader {
  read(snapshotRef: string): Promise<NativePrefixDescriptor | undefined>;
}

/**
 * The record a `snapshotRef` names, resolved to its payload.
 *
 * The reader takes one collaborator rather than the four things resolving needs: parsing a
 * reference, reading a record, checking its kind and reading its payload are one question —
 * "what does this reference name" — and a caller that supplied them separately could supply a
 * policy check that does not match the one the resumability check already made.
 */
export interface PrefixDescriptorSource {
  /**
   * Reads the session-entry payload a reference names, or `undefined` when it names nothing
   * this host holds under that kind.
   *
   * Named for the kind rather than taking it as an argument: a snapshot descriptor is a
   * `session_entry` and nothing else, so which kind to demand is this reader's policy, not a
   * choice each caller makes. `buildPrefixVerifier` and `buildLeafChecker` bind their source
   * the same way — the domain input is the only parameter.
   *
   * Authorization belongs here rather than to the reader: the caller that resolved the
   * checkpoint's references already decided what this reader may see, and a second decision
   * with a different policy would let a checkpoint pass `#isResumable` and fail construction.
   */
  readSessionEntry(reference: string): Promise<string | undefined>;
}

export function buildPrefixDescriptorReader(source: PrefixDescriptorSource): PrefixDescriptorReader {
  return {
    read: async (snapshotRef) => {
      const contents = await source.readSessionEntry(snapshotRef);
      if (contents === undefined) return undefined;
      try {
        const payload = JSON.parse(contents) as Partial<NativePrefixDescriptor>;
        // A payload missing any field describes no prefix. It is refused rather than filled
        // with defaults: `bytes` and `sha256` are what make the check a check.
        if (typeof payload.sessionId !== "string" || typeof payload.entryId !== "string") return undefined;
        if (typeof payload.bytes !== "number" || typeof payload.sha256 !== "string") return undefined;
        return {
          sessionId: payload.sessionId,
          entryId: payload.entryId,
          bytes: payload.bytes,
          sha256: payload.sha256,
        };
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Reports whether the file still holds exactly the prefix the descriptor recorded.
 *
 * The hash is over the first `bytes` bytes, which is the complete-entry prefix ending at
 * `entryId`. A file that is shorter than that never held the prefix; one whose first `bytes`
 * bytes hash differently is a different prefix under the same name.
 */
function prefixMatches(file: string, descriptor: NativePrefixDescriptor): boolean {
  let contents: Buffer;
  try {
    contents = readFileSync(file);
  } catch {
    return false;
  }
  if (contents.byteLength < descriptor.bytes) return false;
  const prefix = contents.subarray(0, descriptor.bytes);
  return createHash("sha256").update(prefix).digest("hex") === descriptor.sha256;
}

export function buildSessionBranchConstructor(
  store: ExecutionStore,
  descriptors: PrefixDescriptorReader,
): SessionBranchConstructor {
  return async (position) => {
    const { sessionId, observedEntryId, resumeEntryId, snapshotRef } = position;
    const entry = store.readNativeEntries(sessionId).find((candidate) => candidate.entryId === resumeEntryId);
    if (entry === undefined) return undefined;
    if (!existsSync(entry.sessionLocator)) return undefined;

    // The prefix the checkpoint recorded, and the file that has to still hold it.
    const descriptor = await descriptors.read(snapshotRef);
    if (descriptor === undefined) return undefined;
    // The descriptor describes the *hook* position, which is `observedEntryId`:
    // `docs/run-lifecycle.md` §Checkpoints says "`observedEntryId` is the actual hook
    // position; `resumeEntryId` is that entry or a preceding native entry with coherent
    // tool-use/result history". Comparing it to `resumeEntryId` instead would reject every
    // checkpoint whose safe anchor precedes the hook, which the contract explicitly allows.
    //
    // Naming the pair it must match still does the job the equality was there for: a
    // reference that resolved to another position's snapshot would verify one prefix and
    // branch another.
    if (descriptor.sessionId !== sessionId || descriptor.entryId !== observedEntryId) return undefined;
    if (!prefixMatches(entry.sessionLocator, descriptor)) return undefined;

    try {
      // Opened rather than constructed: `createBranchedSession` needs the file's entries in
      // memory, and opening is also what proves the file is readable before a generation is
      // published against it.
      const manager = SessionManager.open(entry.sessionLocator, undefined, undefined);
      // The entry has to be one this file actually holds. A checkpoint that names an entry
      // from another session would otherwise branch this file at whatever happened to match,
      // which is a different conversation.
      if (!manager.getEntries().some((candidate) => candidate.id === resumeEntryId)) return undefined;
      return manager.createBranchedSession(resumeEntryId);
    } catch {
      return undefined;
    }
  };
}
