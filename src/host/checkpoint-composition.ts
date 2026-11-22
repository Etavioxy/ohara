/**
 * The checkpoint service the serving host runs.
 *
 * This composition was inline in the CLI entry, and it was wrong in a way no check could
 * see: `constructBranch` was missing, so every resume died on the service's own guard
 * ("no session-branch constructor is configured") while the tests — each of which injected
 * its own constructor — stayed green. The gap between "the port exists" and "the host
 * plugs anything into it" is exactly what a composition function makes testable: a check
 * can build this and resume through it, instead of trusting the call site to be complete.
 *
 * Every option here answers a question the contract asks, and each is real rather than
 * optimistic:
 *
 * - A reference resolves only when the store holds a record of that kind, so a checkpoint
 *   cannot claim a continuation it does not have.
 * - A pending effect is reconciled when there is none; a non-empty set is not, because
 *   nothing here can say what became of it.
 * - The prefix is verified against the live session host, which is what knows which file a
 *   session identity currently lives in.
 * - The branch is materialised through `createBranchedSession`, the only thing that
 *   produces a real native session file.
 */

import type { ExecutionStore } from "../storage/execution-store.js";
import type { PolicyStore } from "../storage/policies.js";
import type { RecordService } from "../storage/records.js";
import { CheckpointService } from "../run/checkpoints.js";
import { ensureExecutionPolicy } from "./execution-policy.js";
import { buildPrefixVerifier } from "./native-prefix.js";
import { buildPrefixDescriptorReader, buildSessionBranchConstructor } from "./session-branch.js";
import { buildLeafChecker } from "./resumable-leaf.js";
import { parseReference } from "../storage/reference.js";
import type { NativePrefixDescriptor } from "../run/checkpoint-capture.js";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

export interface CheckpointServiceDependencies {
  store: ExecutionStore;
  records: RecordService;
  policies: PolicyStore;
  /** The native session a session identity currently lives in, if one is open. */
  liveSessionManager(sessionId: string): SessionManager | undefined;
}

export function buildCheckpointService(dependencies: CheckpointServiceDependencies): CheckpointService {
  const { store, records, policies } = dependencies;
  return new CheckpointService({
    store,
    records,
    // A checkpoint carries the execution's continuation state, so it is governed by the
    // policy that governs that execution rather than by a literal. Without this the
    // checkpoint is published under a policy no reader can resolve, and every checkpoint
    // reports itself non-resumable.
    policyOfExecution: (executionId) => ensureExecutionPolicy(policies, executionId),
    resolveReference: (reference) => {
      try {
        const parsed = parseReference(reference);
        if (parsed.kind === "configuration") {
          return store.readConfiguration(parsed.id, parsed.revision)?.payloadRef;
        }
        // The record has to be the kind the reference names. Resolving by id and revision
        // alone would let `ohara://context/X` be satisfied by any record `X@1`, so a
        // checkpoint would claim a continuation it does not have. The locator is read only
        // after the kind matches.
        const record = store.readRecord(parsed.id, parsed.revision, () => true);
        if (record === undefined || record.kind !== parsed.kind) return undefined;
        return store.readRecordLocator(parsed.id, parsed.revision);
      } catch {
        return undefined;
      }
    },
    // No pending external effect is recorded yet, so there is nothing to reconcile. An
    // empty set is reconciled by definition; a non-empty one is not, because nothing here
    // can say what became of it. It is written as a predicate rather than a constant so
    // that recording a pending effect makes the answer false without a second edit.
    pendingEffectsReconciled: (references) => references.length === 0,
    // `docs/storage.md` §Events and native history: "Before publishing a checkpoint's
    // native prefix descriptor, the host flushes the referenced session file and verifies
    // the complete-entry prefix hash; an incomplete JSONL tail cannot become a checkpoint
    // position."
    verifyPrefix: buildPrefixVerifier((sessionId) => dependencies.liveSessionManager(sessionId)),
    // `docs/run-lifecycle.md` §Checkpoints: resume "resolves the retained native snapshot
    // and uses its SessionManager's `createBranchedSession(resumeEntryId)` to create a new
    // native session file and identity."
    constructBranch: buildSessionBranchConstructor(
      store,
      // The descriptor is read through the same resolution and the same authority the
      // checkpoint's other references use, so a checkpoint that `#isResumable` accepted
      // cannot then fail at construction: resumability and construction are asking one
      // question, and a second answer would report the checkpoint as both.
      buildPrefixDescriptorReader({
        readSessionEntry: async (reference) => {
          try {
            const parsed = parseReference(reference);
            // Named here rather than passed in: a snapshot descriptor is a `session_entry`,
            // so the kind is this reader's policy.
            if (parsed.kind !== "session_entry") return undefined;
            const record = store.readRecord(parsed.id, parsed.revision, () => true);
            if (record === undefined || record.kind !== "session_entry") return undefined;
            // Read through the record service rather than the locator: the locator is
            // relative to the data root, and the payload is content-addressed, so opening it
            // directly would bypass both the root resolution and the digest check.
            const contents = await records.read(parsed.id, parsed.revision, () => true);
            return contents?.toString("utf8");
          } catch {
            return undefined;
          }
        },
      }),
    ),
    // `docs/run-lifecycle.md` §Checkpoints: "An entry with a tool call still awaiting a
    // result is not a resumable model-context leaf." Without a value here the service
    // compares `isResumableLeaf !== undefined` and skips, so a checkpoint taken mid-call was
    // published as resumable.
    isResumableLeaf: buildLeafChecker((sessionId) => dependencies.liveSessionManager(sessionId)?.getEntries()),
  });
}

/**
 * Publishes the native prefix descriptor a checkpoint's `snapshotRef` names.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "`snapshotRef` resolves an immutable descriptor of
 * the source session, complete-entry byte length and prefix hash." The capture used to
 * compose the reference string itself, which parsed, named nothing, and still reported the
 * checkpoint resumable — so the contract's own check ("references resolve") passed against
 * a reference nothing published.
 *
 * The id is the reference's path, because the resolver reads a record by what the
 * reference names: a publisher that chose a different id would publish a descriptor the
 * checkpoint then fails to resolve. This lives here rather than at the call site for the
 * same reason the service does — a composition nothing constructs is a composition nothing
 * verifies.
 */
export function buildSnapshotPublisher(dependencies: {
  records: RecordService;
  policyOfExecution(executionId: string): string;
  now(): string;
}): (executionId: string, descriptor: NativePrefixDescriptor) => Promise<string> {
  return async (executionId, descriptor) => {
    await dependencies.records.publish(
      {
        id: `${descriptor.sessionId}/${descriptor.entryId}`,
        revision: "1",
        kind: "session_entry",
        content: JSON.stringify(descriptor),
        policyRef: dependencies.policyOfExecution(executionId),
        recordedAt: dependencies.now(),
      },
      () => true,
    );
    return `ohara://session_entry/${descriptor.sessionId}/${descriptor.entryId}?revision=1`;
  };
}
