/**
 * Captures, resolves and resumes checkpoints, and constructs forks.
 *
 * A checkpoint records continuation state without exposing checkpoint
 * management to the agent. Publication is gated on a coherent native entry
 * boundary: the caller supplies `verifyPrefix`, which the host implements by
 * flushing the session file and checking the complete-entry prefix hash, because
 * an incomplete JSONL tail cannot become a position. When no verifier is
 * configured the gate is absent, so a host that publishes checkpoints must
 * supply one.
 *
 * Resume preflights authority, revision, references and pending effects before
 * disturbing the active generation. Fork uses the same branch construction
 * without stopping or changing the source execution.
 */

import { randomUUID } from "node:crypto";
import { parseReference } from "../storage/reference.js";
import type { ProducerAuthority } from "../storage/records.js";

/** The revision a checkpoint reference names, or undefined when it names none. */
function revisionOfReference(reference: string): string | undefined {
  try {
    return parseReference(reference).revision;
  } catch {
    return undefined;
  }
}

/**
 * What a refused action already changed, when it changed something.
 *
 * One definition, here, because the fact crosses layers: the checkpoint service observes it,
 * the control service records an execution state from it, and the durable refusal carries it.
 * Two copies of the shape drifted apart once already — the checkpoint service set the flag
 * and the translation layer dropped it — so the shape lives at the lower layer and the upper
 * one imports it.
 */
export interface RefusalEffect {
  /** The superseded generation was brought to rest; the stop was observed. */
  supersededGenerationStopped: boolean;
  /** The session was detached but its writer was never confirmed idle. */
  supersededGenerationDetached?: boolean;
}

export interface SessionPosition {
  executionId: string;
  sessionId: string;
  observedEntryId: string;
  resumeEntryId: string;
  snapshotRef: string;
}

/**
 * What kind of position a checkpoint marks.
 *
 * `docs/run-lifecycle.md` §Checkpoints names two: `initial`, recorded "before
 * delivering the task's initial input" with `initialContextRef` and possibly no
 * session positions at all, and `continuation`, produced by task transitions. They
 * are not interchangeable — the initial one "is a root Fork source, not a resumable
 * tool frame, and ordinary resume rejects it as `initial_not_resumable`" — so the
 * kind is a field rather than something a reader infers from an empty position list.
 */
export type CheckpointKind = "initial" | "continuation";

export interface CheckpointInput {
  /**
   * The kind of position.
   *
   * Required rather than defaulted: a capture that did not say which kind it was
   * making would silently become a continuation, which is the resumable one.
   */
  kind: CheckpointKind;
  runId: string;
  generation: string;
  sessionPositions: SessionPosition[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
  /** The resolved input references an `initial` checkpoint exists to carry. */
  initialContextRef?: string;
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
  /** The record service the checkpoint payload is published through. */
  records?: CheckpointRecords;
  /** The policy that governs an execution's records. */
  policyOfExecution?(executionId: string): string | undefined;
  /** Verifies the complete-entry prefix hash of a flushed session file. */
  verifyPrefix?(sessionId: string, entryId: string): boolean;
  /** Reports whether an entry is a resumable model-context leaf. */
  isResumableLeaf?(sessionId: string, entryId: string): boolean;
  /** Resolves a reference; an unresolved one keeps the checkpoint non-resumable. */
  resolveReference?(reference: string): string | undefined;
  /** Reports whether every pending external effect has a reconciled disposition. */
  pendingEffectsReconciled?(references: readonly string[]): boolean;
  /**
   * Materializes a new native session file; undefined means construction failed.
   *
   * Given the whole position rather than two loose strings, because
   * `docs/run-lifecycle.md` §Session-branch construction does not only say which entry to
   * cut at: it says construction "materializes that exact prefix", and the prefix is what
   * `snapshotRef` describes — its byte length and hash. A constructor that received only
   * `(sessionId, resumeEntryId)` could not check the file it is about to read is the file
   * the checkpoint recorded.
   */
  constructBranch?(position: SessionPosition): string | undefined | Promise<string | undefined>;
}

export interface ResumeRequest {
  checkpointId: string;
  expectedRevision: number;
  currentRevision: number;
  authorize(): boolean;
  /**
   * Stops the generation this checkpoint supersedes.
   *
   * Called before the branch is constructed, so the order is the one
   * `docs/run-lifecycle.md` §Checkpoints states: "It then stops that generation and creates
   * a new one". A throw refuses the resume — `:160`, "failures must not partially activate
   * a generation" — which is why the seam is synchronous: a caller that had to await a
   * promise could not report the refusal from inside this synchronous operation, and the
   * observable requirement is that the superseded session takes no further work, not that
   * its abort promise has settled.
   */
  stopGeneration(): void | Promise<void>;
  startGeneration(branchSessionPath: string): void;
}

/**
 * Whether a Fork keeps its source task as an active instruction.
 *
 * `docs/run-lifecycle.md` §Fork: "`direction` defaults to `retain_task`; explicit
 * `release_task` is allowed only at an initial checkpoint." Release omits the source
 * assignment, the source Goal Harness continuation and pending orchestration
 * deliveries, so it is meaningful exactly where those are still unformed: before the
 * first delivery.
 */
export type ForkDirection = "retain_task" | "release_task";

export interface ForkRequest {
  checkpointId: string;
  question: string;
  /** Defaults to `retain_task`; `release_task` needs an initial checkpoint. */
  direction?: ForkDirection;
  /** Reports whether the caller may read the checkpoint it forks from. */
  authorize(): boolean;
  stopSource?(): void;
}

export interface ForkResult {
  executionId: string;
  role: "fork";
  sourceExecutionId: string;
  revision: number;
  question: string;
  /**
   * Which direction the Fork took, resolved rather than omitted.
   *
   * A caller that had to apply the default itself would have two places where "omitted
   * means retain" lives, and the store would then record a Fork whose direction depends
   * on who read it.
   */
  direction: ForkDirection;
  /**
   * The native session file the Fork continues from.
   *
   * Present for a continuation fork, where the branch *is* the new session, and absent
   * for an initial fork, which "constructs a fresh Pi session from its validated context
   * manifest, not `createBranchedSession` with a fabricated empty leaf"
   * (`docs/run-lifecycle.md` §Fork). The caller needs it to open the session: a Fork that
   * reported only an identity would be a `running` row with nothing behind it.
   */
  branchSessionPath?: string;
  parentResultSlot?: undefined;
}

export class CheckpointError extends Error {
  /**
   * A stable identifier for the refusal.
   *
   * `docs/run-lifecycle.md` §Checkpoints names one: "ordinary resume rejects it as
   * `initial_not_resumable`". A caller that can only read a message cannot tell that
   * refusal from "this checkpoint is unusable".
   */
  readonly code: string;

  /**
   * What this refusal already changed, when it changed something.
   *
   * `docs/run-lifecycle.md` §Checkpoints orders resume as stop-then-create, so a failure
   * after the stop is a partial effect. A caller that recorded "nothing happened" for it
   * would misstate the execution's state — and a stop that was never acknowledged is not a
   * stop, so it says which of the two happened.
   */
  readonly effect?: RefusalEffect;

  constructor(message: string, code = "checkpoint_unusable", effect?: RefusalEffect) {
    super(message);
    this.name = "CheckpointError";
    this.code = code;
    if (effect !== undefined) this.effect = effect;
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
}

/** Reads a published checkpoint payload back by its digest. */
/**
 * The record surface a checkpoint publishes through.
 *
 * Publication goes through the record service rather than `putRecord`, so a
 * checkpoint is subject to the same producer-authority check as any other
 * record instead of being a second, unchecked way to create one.
 */
export interface CheckpointRecords {
  publish(
    input: {
      id: string;
      revision: string;
      kind: "checkpoint";
      content: string;
      policyRef: string;
      recordedAt: string;
    },
    authority: ProducerAuthority,
  ): Promise<{ sha256: string }>;
  read(id: string, revision: string, authorize: (policyRef: string) => boolean): Promise<Buffer | undefined>;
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
   *
   * Publication goes through the record service, so a checkpoint is subject to
   * the same producer-authority check as any other record rather than being a
   * second, unchecked way to create one.
   */
  async publish(checkpoint: CheckpointState, authority: ProducerAuthority): Promise<void> {
    const store = this.#options.store;
    const records = this.#options.records;
    if (store === undefined || records === undefined) {
      throw new CheckpointError("no record service is configured; the checkpoint cannot be published");
    }

    const stateRef = `ohara://checkpoint/${checkpoint.checkpointId}?revision=1`;
    await records.publish(
      {
        id: checkpoint.checkpointId,
        revision: "1",
        kind: "checkpoint",
        content: JSON.stringify(checkpoint),
        // The policy is the execution's own, not a literal: a checkpoint carries
        // the execution's continuation state, so it is governed by whatever
        // governs that execution.
        policyRef: this.#options.policyOfExecution?.(checkpoint.runId) ?? "checkpoint-policy",
        recordedAt: new Date().toISOString(),
      },
      authority,
    );
    store.recordCheckpoint({
      checkpointId: checkpoint.checkpointId,
      executionId: checkpoint.runId,
      generation: checkpoint.generation,
      stateRef,
      eventSeq: 0,
    });
  }

  /**
   * Reports whether every reference resolves and every pending effect is settled.
   *
   * A missing resolver is not a pass. The contract requires a checkpoint to be
   * resumable only when its references resolve and its pending external effects
   * have a reconciled disposition, so a host that cannot answer either question
   * cannot claim the checkpoint is resumable.
   */
  #isResumable(input: CheckpointInput): boolean {
    // An `initial` checkpoint is a Fork source, never a resume target: it marks the
    // position *before* the first delivery, so there is no model context to continue
    // and nothing a branch could contain. Its references may all resolve, which is
    // why this is checked before them rather than after.
    if (input.kind === "initial") return false;
    const resolveReference = this.#options.resolveReference;
    const pendingEffectsReconciled = this.#options.pendingEffectsReconciled;
    if (resolveReference === undefined || pendingEffectsReconciled === undefined) {
      return false;
    }

    const references = [
      input.continuationRef,
      input.memoryVersionRef,
      input.configurationRef,
      ...input.pendingActionRefs,
    ];
    for (const reference of references) {
      if (resolveReference(reference) === undefined) return false;
    }
    // Each position's `snapshotRef` is a reference too, and `docs/run-lifecycle.md`
    // §Checkpoints makes it "an immutable descriptor of the source session, complete-entry
    // byte length and prefix hash". It was the one reference the resumability check skipped,
    // so a checkpoint could report itself resumable while the prefix it names had never been
    // published — and the resume would then branch from whatever the live file held.
    for (const position of input.sessionPositions) {
      if (resolveReference(position.snapshotRef) === undefined) return false;
    }
    return pendingEffectsReconciled(input.pendingActionRefs);
  }

  /**
   * Resolves a checkpoint this process captured.
   *
   * The caller must be authorized for it: a checkpoint carries the execution's
   * continuation state, so knowing its id is not permission to read it. The
   * authorization is checked here rather than only on the stored path, because
   * the in-memory map is the same data reached by a second route.
   */
  resolve(checkpointId: string, authorize: (policyRef: string) => boolean): CheckpointState {
    const checkpoint = this.#checkpoints.get(checkpointId);
    if (checkpoint === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    if (!authorize(this.#policyOf(checkpoint))) {
      // Denial and absence are reported the same way.
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    return checkpoint;
  }

  /**
   * Reports whether a checkpoint this process holds can be resumed right now.
   *
   * The captured flag records what was true at capture time; a reference can
   * stop resolving afterwards, so the question is re-answered rather than
   * trusted. A caller that needs to know whether a resume control should be
   * offered asks this, not whether the record is readable.
   *
   * Only the in-memory copy is consulted: reading a stored payload is
   * asynchronous and authorized, and a snapshot reader cannot await it. A
   * checkpoint this process did not capture therefore reports false, which is
   * the safe answer — the control stays disabled rather than offering a resume
   * that would then have to be refused.
   */
  /**
   * The policy a checkpoint was captured under.
   *
   * Exposed because resume has to authorize the same principal against the same policy
   * that `resolve` would, and a caller that had to guess it would be authorizing
   * against something else.
   */
  policyRefOf(checkpointId: string): string {
    const checkpoint = this.#checkpoints.get(checkpointId);
    if (checkpoint === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    return this.#policyOf(checkpoint);
  }

  isResumable(checkpointId: string): boolean {
    const checkpoint = this.#checkpoints.get(checkpointId);
    if (checkpoint === undefined) return false;
    return checkpoint.resumable && this.#isResumable(checkpoint);
  }

  #policyOf(checkpoint: CheckpointState): string {
    return this.#options.policyOfExecution?.(checkpoint.runId) ?? "checkpoint-policy";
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
    if (inMemory !== undefined) {
      // The in-memory copy is the same data as the stored one, so it goes through
      // the same check rather than short-circuiting it.
      return this.resolve(checkpointId, authorize);
    }

    const store = this.#options.store;
    const records = this.#options.records;
    if (store === undefined || records === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    const stored = store.readCheckpoint(checkpointId);
    if (stored === undefined) {
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    // The row names the published revision; reading it from the reference keeps
    // the row and the record in step instead of assuming revision 1.
    const revision = revisionOfReference(stored.stateRef);
    if (revision === undefined) {
      throw new CheckpointError(`the checkpoint row names no readable revision: ${checkpointId}`);
    }
    const payload = await records.read(checkpointId, revision, authorize);    if (payload === undefined) {
      // Denial and absence are reported the same way, so a caller cannot use
      // this path to learn that a checkpoint it may not read exists.
      throw new CheckpointError(`unknown checkpoint: ${checkpointId}`);
    }
    const rebuilt = this.#parseState(payload, checkpointId);
    this.#checkpoints.set(checkpointId, rebuilt);
    return rebuilt;
  }

  /**
   * Rebuilds a checkpoint from its published payload.
   *
   * A truncated or malformed payload is a checkpoint error, not a `TypeError`
   * from reading a field off the wrong shape.
   */
  #parseState(payload: Buffer, checkpointId: string): CheckpointState {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.toString("utf8"));
    } catch {
      throw new CheckpointError(`the checkpoint payload is not readable: ${checkpointId}`);
    }
    if (typeof parsed !== "object" || parsed === null) {
      throw new CheckpointError(`the checkpoint payload is not an object: ${checkpointId}`);
    }
    const candidate = parsed as Partial<CheckpointState>;
    if (
      typeof candidate.checkpointId !== "string" ||
      typeof candidate.runId !== "string" ||
      typeof candidate.generation !== "string" ||
      typeof candidate.resumable !== "boolean" ||
      !Array.isArray(candidate.sessionPositions)
    ) {
      throw new CheckpointError(`the checkpoint payload is missing required fields: ${checkpointId}`);
    }
    return candidate as CheckpointState;
  }

  /**
   * Resumes from a checkpoint.
   *
   * Preflight runs before the active generation is disturbed, so a failed
   * preflight leaves it running.
   */
  async resume(request: ResumeRequest): Promise<{
    generation: string;
    branchSessionPath: string;
    /** The continuation the new generation is started with, as the checkpoint recorded it. */
    continuationRef: string;
  }> {
    // `resolve` runs the authority check, so a checkpoint the caller may not read
    // is refused here, before the revision comparison and before the active
    // generation is disturbed.
    const checkpoint = this.resolve(request.checkpointId, () => request.authorize());

    if (request.expectedRevision !== request.currentRevision) {
      throw new CheckpointError(
        `expected revision ${request.expectedRevision} but the execution is at ${request.currentRevision}`,
      );
    }
    // The captured `resumable` flag records what was true at capture time. A
    // reference can stop resolving or a pending effect can lose its reconciled
    // disposition afterwards, so the check is re-run here rather than trusted.
    if (checkpoint.kind === "initial") {
      // `docs/run-lifecycle.md` §Checkpoints names the code, so a client can tell
      // "fork from this" from "this is broken".
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} is an initial checkpoint`, "initial_not_resumable");
    }
    if (!checkpoint.resumable || !this.#isResumable(checkpoint)) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} is not resumable`);
    }

    const position = checkpoint.sessionPositions[0];
    if (position === undefined) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} has no session position`);
    }

    // Branch construction is the only way to obtain a real native session file.
    // A fabricated path would start a generation that has no file behind it.
    const construct = this.#options.constructBranch;
    if (construct === undefined) {
      throw new CheckpointError("no session-branch constructor is configured; resume cannot start a generation");
    }
    // Stopped before the branch exists, not after: `docs/run-lifecycle.md` §Checkpoints
    // states the order as "It then stops that generation and creates a new one", and branch
    // construction is itself creation — `SessionManager.createBranchedSession` produces a
    // new native file and identity. Stopping afterwards would let the source write while
    // the branch snapshots it.
    // Awaited, because the wait is the point: `docs/pi-integration.md` §Session ownership
    // holds that "Only one live session writer may own a native session file", and the
    // branch is cut from that file. A stop that only asked for cancellation would leave the
    // writer live at the instant of construction.
    //
    // A stop that fails is not "nothing happened": the session may already be detached while
    // its writer was never confirmed idle. The error carries which of the two it was, because
    // the caller records execution state from it and `docs/run-lifecycle.md` §Execution states
    // keeps an unacknowledged stop at `stopping` rather than settling it.
    try {
      await request.stopGeneration();
    } catch (error) {
      const effect = (error as { effect?: { supersededGenerationStopped?: unknown; supersededGenerationDetached?: unknown } }).effect;
      throw new CheckpointError(
        error instanceof Error ? error.message : String(error),
        "checkpoint_unusable",
        {
          supersededGenerationStopped: effect?.supersededGenerationStopped === true,
          ...(effect?.supersededGenerationDetached === true ? { supersededGenerationDetached: true } : {}),
        },
      );
    }
    // A refusal from here on is a *partial* effect: the source generation is already stopped
    // and no new one was published. `docs/run-lifecycle.md` §Checkpoints: "Failed
    // construction does not publish an active generation" — it does not say the source keeps
    // running, because it cannot: the stop came first. The error carries what was done so a
    // caller records "the superseded generation was stopped" rather than the false
    // reassurance that nothing happened.
    // Caught rather than only handling `undefined`: a constructor that throws (the SDK
    // refusing the file) and one that answers `undefined` are the same outcome for the
    // caller, and both happen after the stop.
    const branchSessionPath = await (async () => {
      try {
        return await construct(position);
      } catch {
        return undefined;
      }
    })();
    if (branchSessionPath === undefined) {
      throw new CheckpointError(
        "session-branch construction failed; the superseded generation was stopped and no active generation was published",
        "checkpoint_unusable",
        { supersededGenerationStopped: true },
      );
    }

    request.startGeneration(branchSessionPath);

    return {
      generation: String(Number(checkpoint.generation) + 1),
      branchSessionPath,
      // The new generation is started with what this reference resolves, so the service
      // reports it beside the branch: a caller that had to look the checkpoint up again
      // would be re-deriving which checkpoint it just resumed.
      continuationRef: checkpoint.continuationRef,
    };
  }

  /** Starts an independent inquiry from a checkpoint without touching the source. */
  async fork(request: ForkRequest): Promise<ForkResult> {
    const checkpoint = this.resolve(request.checkpointId, () => request.authorize());
    // "explicit `release_task` is allowed only at an initial checkpoint": release omits
    // the source task and its continuation, and a continuation checkpoint exists
    // precisely to carry those. Refused with a code rather than downgraded, because a
    // silently retained task would be a Fork the caller did not ask for.
    const direction = request.direction ?? "retain_task";
    if (direction === "release_task" && checkpoint.kind !== "initial") {
      throw new CheckpointError(
        `checkpoint ${checkpoint.checkpointId} is a continuation; release_task needs an initial checkpoint`,
        "release_task_requires_initial_checkpoint",
      );
    }
    // An `initial` checkpoint is "a root Fork source" (`docs/run-lifecycle.md`
    // §Checkpoints) and by definition may carry no session positions: it marks the
    // position before the first delivery. A fork from it therefore starts with no
    // native history and no branch to construct, which is how an independent inquiry
    // begins from a task's resolved context rather than from a conversation.
    if (checkpoint.kind === "initial") {
      return {
        executionId: randomUUID(),
        role: "fork",
        sourceExecutionId: checkpoint.runId,
        revision: 1,
        question: request.question,
        direction,
      };
    }

    const position = checkpoint.sessionPositions[0];
    if (position === undefined) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} has no session position`);
    }
    if (!checkpoint.resumable) {
      throw new CheckpointError(`checkpoint ${checkpoint.checkpointId} is not resumable`);
    }
    if (this.#options.constructBranch === undefined) {
      throw new CheckpointError("no session-branch constructor is configured; fork cannot start");
    }
    const branchSessionPath = await this.#options.constructBranch(position);
    if (branchSessionPath === undefined) {
      throw new CheckpointError("session-branch construction failed; no fork was started", "fork_branch_unavailable");
    }

    return {
      executionId: randomUUID(),
      role: "fork",
      sourceExecutionId: checkpoint.runId,
      revision: 1,
      question: request.question,
      direction,
      branchSessionPath,
    };
  }
}
