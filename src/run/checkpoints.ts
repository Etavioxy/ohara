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

import { createHash, randomUUID } from "node:crypto";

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
  /**
   * The durable store.
   *
   * A checkpoint that lives only in memory is lost on restart, and a resume
   * after a restart would then have nothing to resume from.
   */
  store?: CheckpointStore;
  /** The content-object store the checkpoint payload is written to. */
  payloads?: CheckpointPayloads;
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

/**
 * The durable surface a checkpoint needs.
 *
 * The checkpoint state is published as an immutable record whose payload is the
 * serialized state, and the row names that record. A restart resolves the same
 * checkpoint by reading the payload back, rather than losing it with the
 * process.
 */
export interface CheckpointStore {
  recordCheckpoint(row: {
    checkpointId: string;
    executionId: string;
    generation: string;
    stateRef: string;
    eventSeq: number;
  }): void;
  readCheckpoint(checkpointId: string): { stateRef: string } | undefined;
  putRecord(row: {
    id: string;
    revision: string;
    kind: string;
    contentLocator: string;
    sha256: string;
    policyRef: string;
    recordedAt: string;
  }): void;
  readRecord(
    id: string,
    revision: string,
    authorize: (policyRef: string) => boolean,
  ): { sha256: string } | undefined;
}

/** Reads a published checkpoint payload back by its digest. */
export interface CheckpointPayloads {
  read(sha256: string): Promise<Buffer>;
  write(content: Buffer): Promise<{ sha256: string }>;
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

  /**
   * Publishes a captured checkpoint.
   *
   * The state is written as a content object and the row names it, so a restart
   * can read the same state back. This is separate from `capture` because it
   * awaits the payload write; `capture` stays synchronous for the hook that
   * calls it.
   */
  async publish(checkpoint: CheckpointState): Promise<void> {
    const store = this.#options.store;
    const payloads = this.#options.payloads;
    if (store === undefined || payloads === undefined) return;

    const written = await payloads.write(Buffer.from(JSON.stringify(checkpoint), "utf8"));
    const stateRef = `ohara://checkpoint/${checkpoint.checkpointId}?revision=1`;
    store.putRecord({
      id: checkpoint.checkpointId,
      revision: "1",
      kind: "checkpoint",
      contentLocator: written.sha256,
      sha256: written.sha256,
      policyRef: "checkpoint-policy",
      recordedAt: new Date().toISOString(),
    });
    store.recordCheckpoint({
      checkpointId: checkpoint.checkpointId,
      executionId: checkpoint.runId,
      generation: checkpoint.generation,
      stateRef,
      eventSeq: 0,
    });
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
   * Resolves a checkpoint, reading it back from the store when this process did
   * not capture it.
   *
   * The row names the published record and the record names the payload, so a
   * checkpoint captured before a restart is still resumable. The read is
   * authorized like any other record read: a checkpoint carries the execution's
   * continuation state, so it is not readable merely because its id is known.
   */
  async resolveStored(
    checkpointId: string,
    authorize: (policyRef: string) => boolean,
  ): Promise<CheckpointState> {
    const inMemory = this.#checkpoints.get(checkpointId);
    if (inMemory !== undefined) return inMemory;

    const store = this.#options.store;
    const payloads = this.#options.payloads;
    if (store === undefined || payloads === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    const stored = store.readCheckpoint(checkpointId);
    if (stored === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    const record = store.readRecord(checkpointId, "1", authorize);
    if (record === undefined) {
      // Denial and absence are reported the same way, so a caller cannot use
      // this path to learn that a checkpoint it may not read exists.
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    const payload = await payloads.read(record.sha256);
    const rebuilt = JSON.parse(payload.toString("utf8")) as CheckpointState;
    this.#checkpoints.set(checkpointId, rebuilt);
    return rebuilt;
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
    // The captured `resumable` flag records what was true at capture time. A
    // reference can stop resolving or a pending effect can lose its reconciled
    // disposition afterwards, so the check is re-run here rather than trusted.
    if (!checkpoint.resumable || !this.#isResumable(checkpoint)) {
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
