/**
 * Captures a checkpoint at a session's current position.
 *
 * The position comes from the session manager, not from the caller: the leaf is
 * what the session actually reached, and a caller-supplied entry id would be a
 * position nothing guarantees exists. A session with no entry has no position to
 * resume from, so capturing there is refused rather than recorded as an empty
 * checkpoint.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { CheckpointService, CheckpointState } from "./checkpoints.js";

export interface CaptureInitialCheckpointInput {
  checkpoints: CheckpointService;
  runId: string;
  generation: string;
  /** The immutable reference to the resolved user/background/resource inputs. */
  initialContextRef: string;
  memoryVersionRef?: string;
  configurationRef?: string;
}

export interface CaptureCheckpointInput {
  checkpoints: CheckpointService;
  manager: SessionManager;
  /**
   * Publishes the native prefix descriptor the checkpoint's `snapshotRef` names.
   *
   * `docs/run-lifecycle.md` §Checkpoints: "`snapshotRef` resolves an immutable descriptor of
   * the source session, complete-entry byte length and prefix hash." Composing the string
   * here instead produced a reference that parsed and named nothing — and because the
   * resolver answered `undefined` only for a kind mismatch, the checkpoint still reported
   * itself resumable. The publisher is the host's record service, and its answer is the
   * reference.
   */
  publishSnapshot?(descriptor: NativePrefixDescriptor): Promise<string>;
  runId: string;
  generation: string;
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs?: string[];
}

export class CheckpointCaptureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckpointCaptureError";
  }
}

/**
 * Captures a checkpoint and publishes it.
 *
 * The observed entry and the resume entry are the same leaf: the session has no
 * later position, so the point it reached is the point it resumes from.
 */
export async function captureCheckpoint(input: CaptureCheckpointInput): Promise<CheckpointState> {
  const leafId = input.manager.getLeafId();
  if (leafId === null) {
    throw new CheckpointCaptureError(
      `the session has no entry to resume from: ${input.manager.getSessionId()}`,
    );
  }

  const descriptor = prefixDescriptorOf(input.manager, leafId);
  const snapshotRef = input.publishSnapshot === undefined
    ? // A host with no record service still gets a reference that says what it is, rather
      // than one that pretends to be a session entry: `undefined` from the resolver is the
      // honest answer, and this shape is the one that produces it.
      `ohara://context/native-prefix/${descriptor.sessionId}/${descriptor.entryId}?revision=${descriptor.sha256.slice(0, 16)}`
    : await input.publishSnapshot(descriptor);

  const captured = input.checkpoints.capture({
    // A hook fires on a task transition, and a transition is a continuation. The
    // `initial` kind is captured by the host before the first delivery, where there
    // is no session to read a leaf from.
    kind: "continuation",
    runId: input.runId,
    generation: input.generation,
    sessionPositions: [
      {
        executionId: input.runId,
        sessionId: input.manager.getSessionId(),
        observedEntryId: leafId,
        resumeEntryId: leafId,
        snapshotRef,
      },
    ],
    continuationRef: input.continuationRef,
    memoryVersionRef: input.memoryVersionRef,
    configurationRef: input.configurationRef,
    pendingActionRefs: input.pendingActionRefs ?? [],
  });

  await input.checkpoints.publish(captured, () => true);
  return captured;
}

/** The immutable descriptor of the native prefix a checkpoint position names. */
export interface NativePrefixDescriptor {
  sessionId: string;
  /** The last entry the prefix contains, which is the position being resumed from. */
  entryId: string;
  /** Bytes of the complete-entry prefix, up to and including `entryId`. */
  bytes: number;
  /** SHA-256 of those bytes. */
  sha256: string;
}

/**
 * Reads the complete-entry prefix ending at `entryId` and describes it.
 *
 * "An incomplete JSONL tail cannot become a checkpoint position" (`docs/storage.md`), so a
 * line that does not parse ends the descriptor at the last complete one rather than hashing
 * a truncated record. The position is still the entry the caller asked for: if the file
 * holds nothing after it, the prefix is exactly the file.
 */
export function prefixDescriptorOf(manager: SessionManager, entryId: string): NativePrefixDescriptor {
  const file = manager.getSessionFile();
  const sessionId = manager.getSessionId();
  const complete: string[] = [];
  if (file !== undefined) {
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      if (line.trim().length === 0) continue;
      try {
        JSON.parse(line);
      } catch {
        // The truncated tail: it is not part of any position.
        break;
      }
      complete.push(line);
    }
  }
  const bytes = `${complete.join("\n")}\n`;
  return {
    sessionId,
    entryId,
    bytes: Buffer.byteLength(bytes, "utf8"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/**
 * Records the `initial` checkpoint a start makes before its first delivery.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "Before delivering the task's initial input,
 * the host records an `initial` checkpoint with an immutable `initialContextRef`…
 * It has no in-flight calls and may have no native session positions; the host never
 * invents a native leaf for an empty session."
 *
 * The empty position list is the whole point: this checkpoint marks where a task was
 * resolved, not where a conversation reached, so there is no leaf to read and none is
 * invented. It is published because a fork after a restart needs to find it.
 */
export async function captureInitialCheckpoint(input: CaptureInitialCheckpointInput): Promise<CheckpointState> {
  const captured = input.checkpoints.capture({
    kind: "initial",
    runId: input.runId,
    generation: input.generation,
    sessionPositions: [],
    continuationRef: input.initialContextRef,
    memoryVersionRef: input.memoryVersionRef ?? "ohara://memory_revision/current?revision=1",
    configurationRef: input.configurationRef ?? "ohara://configuration/runtime?revision=1",
    pendingActionRefs: [],
    initialContextRef: input.initialContextRef,
  });
  await input.checkpoints.publish(captured, () => true);
  return captured;
}
