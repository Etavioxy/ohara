/**
 * Captures a checkpoint at a session's current position.
 *
 * The position comes from the session manager, not from the caller: the leaf is
 * what the session actually reached, and a caller-supplied entry id would be a
 * position nothing guarantees exists. A session with no entry has no position to
 * resume from, so capturing there is refused rather than recorded as an empty
 * checkpoint.
 */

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
        snapshotRef: `ohara://session_entry/${input.manager.getSessionId()}/${leafId}?revision=${input.manager.getSessionId()}:${leafId}`,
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
