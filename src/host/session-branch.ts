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

export function buildPrefixDescriptorReader(
  store: ExecutionStore,
  records: RecordService,
  policies: { authorizes(policyRef: string, principalId: string, resourceId: string, action: string): boolean },
  principalId: string,
  kindOf: (reference: string) => { id: string; revision: string } | undefined,
): PrefixDescriptorReader {
  return {
    read: async (snapshotRef) => {
      const parsed = kindOf(snapshotRef);
      if (parsed === undefined) return undefined;
      const row = store.readRecord(parsed.id, parsed.revision, (policyRef) =>
        policies.authorizes(policyRef, principalId, parsed.id, "read"),
      );
      if (row === undefined || row.kind !== "session_entry") return undefined;
      try {
        // Read through the record service, not by opening the locator: the locator is
        // relative to the data root and the payload is content-addressed, so reading the file
        // directly would bypass both the root resolution and the digest check.
        const contents = await records.read(parsed.id, parsed.revision, (policyRef) =>
          policies.authorizes(policyRef, principalId, parsed.id, "read"),
        );
        if (contents === undefined) return undefined;
        const payload = JSON.parse(contents.toString("utf8")) as Partial<NativePrefixDescriptor>;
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
    const { sessionId, resumeEntryId, snapshotRef } = position;
    const entry = store.readNativeEntries(sessionId).find((candidate) => candidate.entryId === resumeEntryId);
    if (entry === undefined) return undefined;
    if (!existsSync(entry.sessionLocator)) return undefined;

    // The prefix the checkpoint recorded, and the file that has to still hold it.
    const descriptor = await descriptors.read(snapshotRef);
    if (descriptor === undefined) return undefined;
    // The descriptor names which session and which entry it describes. A reference that
    // resolved to another position's snapshot would otherwise verify one prefix and branch
    // another.
    if (descriptor.sessionId !== sessionId || descriptor.entryId !== resumeEntryId) return undefined;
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
