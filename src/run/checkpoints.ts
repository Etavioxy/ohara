/**
 * Captures, resolves and resumes checkpoints, and constructs forks.
 *
 * A checkpoint records continuation state without exposing checkpoint
 * management to the agent. Publication waits for a coherent native entry
 * boundary: the host flushes the session file and verifies the complete-entry
 * prefix hash, because an incomplete JSONL tail cannot become a position.
 *
 * Resume preflights authority, revision, references and pending effects before
 * disturbing the active generation. Fork uses the same branch construction
 * without stopping or changing the source execution.
 */

import { randomUUID } from "node:crypto";

export interface SessionPosition {
  executionId: string;
  sessionId: string;
  observedEntryId: string;
  resumeEntryId: string;
  snapshotRef: string;
}

export interface CheckpointInput {
  runId: string;
  generation: string;
  sessionPositions: SessionPosition[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
}

export interface CheckpointState extends CheckpointInput {
  checkpointId: string;
  resumable: boolean;
}

export interface CheckpointServiceOptions {
  /** Verifies the complete-entry prefix hash of a flushed session file. */
  verifyPrefix?(sessionId: string, entryId: string): boolean;
  /** Reports whether an entry is a resumable model-context leaf. */
  isResumableLeaf?(sessionId: string, entryId: string): boolean;
  /** Resolves a reference; an unresolved one keeps the checkpoint non-resumable. */
  resolveReference?(reference: string): string | undefined;
  /** Reports whether every pending external effect has a reconciled disposition. */
  pendingEffectsReconciled?(references: readonly string[]): boolean;
  /** Materializes a new native session file; undefined means construction failed. */
  constructBranch?(sessionId: string, resumeEntryId: string): string | undefined;
}

export interface ResumeRequest {
  checkpointId: string;
  expectedRevision: number;
  currentRevision: number;
  authorize(): boolean;
  stopGeneration(): void;
  startGeneration(branchSessionPath: string): void;
}

export interface ForkRequest {
  checkpointId: string;
  question: string;
  stopSource?(): void;
}

export interface ForkResult {
  executionId: string;
  role: "fork";
  sourceExecutionId: string;
  revision: number;
  question: string;
  parentResultSlot?: undefined;
}

export class CheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckpointError";
  }
}

export class CheckpointService {
  readonly #checkpoints = new Map<string, CheckpointState>();
  readonly #options: CheckpointServiceOptions;

  constructor(options: CheckpointServiceOptions = {}) {
    this.#options = options;
  }

  /**
   * Captures a checkpoint at the hook position.
   *
   * The checkpoint is published only after the native prefix verifies and the
   * resume position is a resumable leaf.
   */
  capture(input: CheckpointInput): CheckpointState {
    for (const position of input.sessionPositions) {
      if (this.#options.verifyPrefix !== undefined && !this.#options.verifyPrefix(position.sessionId, position.observedEntryId)) {
        throw new CheckpointError(
          `the native prefix of ${position.sessionId} does not verify; an incomplete tail cannot be a checkpoint position`,
        );
      }
      if (this.#options.isResumableLeaf !== undefined && !this.#options.isResumableLeaf(position.sessionId, position.resumeEntryId)) {
        throw new CheckpointError(
          `entry ${position.resumeEntryId} is not a resumable model-context leaf`,
        );
      }
    }

    const resumable = this.#isResumable(input);
    const checkpoint: CheckpointState = { ...input, checkpointId: randomUUID(), resumable };
    this.#checkpoints.set(checkpoint.checkpointId, checkpoint);
    return checkpoint;
  }

  #isResumable(input: CheckpointInput): boolean {
    const references = [
      input.continuationRef,
      input.memoryVersionRef,
      input.configurationRef,
      ...input.pendingActionRefs,
    ];
    if (this.#options.resolveReference !== undefined) {
      for (const reference of references) {
        if (this.#options.resolveReference(reference) === undefined) return false;
      }
    }
    if (
      this.#options.pendingEffectsReconciled !== undefined &&
      !this.#options.pendingEffectsReconciled(input.pendingActionRefs)
    ) {
      return false;
    }
    return true;
  }

  resolve(checkpointId: string): CheckpointState {
    const checkpoint = this.#checkpoints.get(checkpointId);
    if (checkpoint === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    return checkpoint;
  }

  /**
   * Resumes from a checkpoint.
   *
   * Preflight runs before the active generation is disturbed, so a failed
   * preflight leaves it running.
   */
  resume(request: ResumeRequest): { generation: string; branchSessionPath: string } {
    const checkpoint = this.resolve(request.checkpointId);

    if (request.expectedRevision !== request.currentRevision) {
      throw new CheckpointError(
        `expected revision ${request.expectedRevision} but the execution is at ${request.currentRevision}`,
      );
    }
    if (!request.authorize()) {
      throw new CheckpointError("present authority does not permit resuming this checkpoint");
    }
    if (!checkpoint.resumable) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} is not resumable`);
    }

    const position = checkpoint.sessionPositions[0];
    if (position === undefined) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} has no session position`);
    }

    // Branch construction is the only way to obtain a real native session file.
    // A fabricated path would start a generation that has no file behind it.
    if (this.#options.constructBranch === undefined) {
      throw new CheckpointError("no session-branch constructor is configured; resume cannot start a generation");
    }
    const branchSessionPath = this.#options.constructBranch(position.sessionId, position.resumeEntryId);
    if (branchSessionPath === undefined) {
      throw new CheckpointError("session-branch construction failed; no active generation was published");
    }

    request.stopGeneration();
    request.startGeneration(branchSessionPath);

    return {
      generation: String(Number(checkpoint.generation) + 1),
      branchSessionPath,
    };
  }

  /** Starts an independent inquiry from a checkpoint without touching the source. */
  fork(request: ForkRequest): ForkResult {
    const checkpoint = this.resolve(request.checkpointId);
    const position = checkpoint.sessionPositions[0];
    if (position === undefined) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} has no session position`);
    }
    if (!checkpoint.resumable) {
      throw new CheckpointError(`checkpoint  is not resumable`);
    }
    if (this.#options.constructBranch === undefined) {
      throw new CheckpointError("no session-branch constructor is configured; fork cannot start");
    }
    if (this.#options.constructBranch(position.sessionId, position.resumeEntryId) === undefined) {
      throw new CheckpointError("session-branch construction failed; no fork was started");
    }

    return {
      executionId: randomUUID(),
      role: "fork",
      sourceExecutionId: checkpoint.runId,
      revision: 1,
      question: request.question,
    };
  }
}
