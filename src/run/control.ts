/**
 * Accepts and records execution control actions.
 *
 * Every action carries a request ID and an authenticated actor. A repeated
 * request ID with the same payload returns the recorded outcome; reuse with a
 * different payload fails. Control revisions advance on accepted controls and
 * lifecycle transitions, not on token deltas or ordinary progress events.
 */

import { randomUUID } from "node:crypto";

// A type-only import: the shape is defined where the fact is observed, and this module
// consumes it. Nothing is loaded from `checkpoints.js` at runtime, so the injection that
// keeps these two independent stays as it was.
import type { RefusalEffect } from "./checkpoints.js";

export type { RefusalEffect };

export type ExecutionState =
  | "ready"
  | "running"
  | "waiting"
  | "stopping"
  | "stopped"
  | "completed"
  | "failed"
  | "interrupted";

export type ExecutionAction =
  | { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string }
  | { kind: "wake"; executionId: string; prompt: string }
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | {
    kind: "fork";
    executionId: string;
    checkpointId: string;
    question: string;
    /** Defaults to `retain_task`; `release_task` needs an initial checkpoint. */
    direction?: "retain_task" | "release_task";
  };

export interface ControlActor {
  principalId: string;
}

export interface ControlRequest {
  requestId: string;
  actor: ControlActor;
  action: ExecutionAction;
  expectedRevision?: number;
}

export interface ControlOutcome {
  requestId: string;
  accepted: boolean;
  state: ExecutionState;
  executionId?: string;
  revision?: number;
  reason?: string;
  /** Present on an accepted fork: the direction it took is part of the answer. */
  direction?: "retain_task" | "release_task";
  /**
   * When the host accepted the action.
   *
   * `docs/run-lifecycle.md` §Session listing sorts and displays a session by when it started, and
   * a start is when the action was accepted rather than when a caller got round to writing a row
   * about it. Stamping it here also makes a replay honest: a repeated request returns this
   * recorded outcome, so the row is not re-dated by the retry.
   */
  acceptedAt?: string;
  /**
   * Present on an accepted `wake`: whether its prompt reached a live session.
   *
   * `false` says the text was not delivered — there is no session between generations —
   * so a caller that needs it delivered knows to start the next one rather than assuming
   * the run picked it up.
   */
  delivered?: boolean;
}

export type ControlFailureCode =
  | "revision_conflict"
  | "rejected_action"
  | "request_payload_mismatch"
  /** A request whose identity was claimed but whose outcome was never recorded. */
  | "unresolved_request"
  | "unreadable_input"
  | "unknown_execution";

/**
 * What a refused request leaves in its durable row.
 *
 * `docs/host-connection-protocol.md` §Request lookup: a repeated request is answered with a
 * "failed outcome, with safe error". The code and message are the refusal the first caller
 * received, so a retry learns the same thing the original submit did.
 */
/**
 * A refusal that changed something before it failed.
 *
 * `docs/run-lifecycle.md` §Checkpoints orders resume as stop-then-create, so a construction
 * failure happens after the source generation was addressed: recording "accepted: false"
 * alone would tell a reader the execution is where it was.
 */
function refusalOf(
  requestId: string,
  error: unknown,
): { requestId: string; accepted: false; code: string; message: string; effect?: RefusalEffect } {
  const code = typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : "internal_error";
  const message = error instanceof Error ? error.message : String(error);
  // The effect is passed through rather than reduced to one boolean: "the stop was observed"
  // and "the session was detached but not confirmed idle" are different facts, and the caller
  // records a different execution state for each.
  const effect = (error as { effect?: Partial<RefusalEffect> }).effect;
  if (effect === undefined) return { requestId, accepted: false, code, message };
  return {
    requestId,
    accepted: false,
    code,
    message,
    effect: {
      supersededGenerationStopped: effect.supersededGenerationStopped === true,
      ...(effect.supersededGenerationDetached === true ? { supersededGenerationDetached: true } : {}),
    },
  };
}

export class ControlError extends Error {
  readonly code: ControlFailureCode;

  /**
   * What the refused action already changed, when it changed something.
   *
   * A refusal reported at the control level still has to carry the effect the layer below
   * observed: a resume that stopped the superseded generation and then failed did stop it,
   * and the caller records execution state from this flag.
   */
  readonly effect?: RefusalEffect;

  constructor(code: ControlFailureCode, message: string, effect?: RefusalEffect) {
    super(message);
    this.name = "ControlError";
    this.code = code;
    if (effect !== undefined) this.effect = effect;
  }
}

interface ExecutionRecord {
  id: string;
  state: ExecutionState;
  revision: number;
  generation: string;
}

export interface ControlServiceOptions {
  /**
   * Resolves an input reference for a principal.
   *
   * `undefined` means the input is missing or the principal may not read it; the
   * two are deliberately indistinguishable, and either prevents activation.
   */
  readInput(reference: string, principalId: string): string | undefined;
  /**
   * Starts the work an accepted `start` describes.
   *
   * The control service records that an execution is running; this is what makes
   * it run. Without it the execution stays `running` with no session behind it,
   * and nothing ever settles it.
   */
  startExecution?(request: {
    executionId: string;
    generation: string;
    aboutMe: string;
    whither: string;
    prompt: string;
  }): void;
  /** Cancels work owned by an execution when it stops. */
  cancelOwnedWork?(executionId: string): void;
  /**
   * Writes an execution's current state and revision durably.
   *
   * `docs/storage.md` §Durability has the execution's state be authoritative, and a host
   * that restarts reads the row rather than the process it lost. Without this the row keeps
   * the state it was created with — a stopped or failed execution reads as `running` after
   * a restart — so every transition is reported here after the in-memory move.
   */
  persistExecution?(executionId: string, state: ExecutionState, revision: number, generation: string): void;
  /**
   * Hands a `wake`'s prompt to the work it wakes.
   *
   * `activate` asks a waiting execution to start; `follow_up` queues the text at the next
   * delivery boundary of a running one. `false` means there is no live session to take it,
   * which the response reports so the caller is not told a delivery happened.
   */
  deliver?(executionId: string, prompt: string, mode: "activate" | "follow_up"): boolean | void;
  /** Invalidates pending deliveries from a superseded generation. */
  invalidateDeliveries?(executionId: string, generation: string): void;
  /**
   * Preflights a resume against the checkpoint service.
   *
   * The actor is passed so the preflight can decide whether this caller may read
   * the checkpoint, rather than only whether the checkpoint exists.
   */
  preflightResume?(executionId: string, checkpointId: string, actor: ControlActor): void;
  /**
   * Runs the checkpoint service's fork.
   *
   * Like `resumeCheckpoint`, this is the service's own operation rather than a
   * preflight: the direction rule ("explicit `release_task` is allowed only at an
   * initial checkpoint") and the branch construction both live there, and a second
   * copy here would be the weaker one.
   */
  forkCheckpoint?(
    executionId: string,
    checkpointId: string,
    actor: ControlActor,
    request: { question: string; direction?: "retain_task" | "release_task" },
  ):
    | { executionId: string; direction: "retain_task" | "release_task"; branchSessionPath?: string }
    | Promise<{ executionId: string; direction: "retain_task" | "release_task"; branchSessionPath?: string }>;
  /**
   * Starts the Fork's session.
   *
   * `docs/run-lifecycle.md` §Fork: "Fork creates an independently identified execution
   * without stopping or changing its source… Each Fork has its own session, control
   * revision and state." Registering a `running` row without opening that session leaves
   * an execution nothing will ever prompt or settle — the same defect the start path had
   * before `startExecution` existed.
   */
  startForked?(request: {
    executionId: string;
    question: string;
    direction: "retain_task" | "release_task";
    branchSessionPath?: string;
  }): void;
  /**
   * Resumes from a checkpoint, and returns the native branch that continues it.
   *
   * Called *before* the revision moves, because `docs/run-lifecycle.md` §Checkpoints
   * makes the branch the thing resume is: a resume that bumped the revision and then
   * found no branch would leave the execution claiming a generation whose session file
   * does not exist.
   *
   * This is the checkpoint service's own `resume`, not a preflight beside it, because
   * the rule it enforces has three parts — "A checkpoint is resumable only after
   * references resolve, each materialized session has a valid anchor, and pending
   * external effects have a reconciled disposition" — plus the `initial_not_resumable`
   * refusal. Re-deriving any of that at a call site is a second home for it.
   *
   * Throws a `CheckpointError`-shaped failure, which the caller maps to a refused
   * action.
   *
   * `continuationRef` travels with the branch because the new generation is started with
   * the facts that reference resolves — `docs/run-lifecycle.md` §Checkpoints: "The host
   * restarts from the safe anchor and supplies the context manifest and persisted child
   * outcomes as ordinary input." A resume that reported only the file would leave the
   * opening call site with nothing to prompt the model and a fixed sentence in its place.
   */
  resumeCheckpoint?(
    executionId: string,
    checkpointId: string,
    actor: ControlActor,
    currentRevision: number,
  ): { branchSessionPath: string; continuationRef?: string } | Promise<{ branchSessionPath: string; continuationRef?: string }>;
  /**
   * Publishes the generation the branch belongs to.
   *
   * The control service owns the revision and the generation number; the store owns
   * the session row. This is where the two meet, and it runs only after the branch
   * exists.
   */
  publishGeneration?(
    executionId: string,
    generation: string,
    branch: { branchSessionPath: string; continuationRef?: string },
  ): void;
  /**
   * Durable request log.
   *
   * A replay after a restart must return the recorded outcome rather than
   * creating a second execution, so the log outlives the process.
   */
  requests?: {
    read(requestId: string): { payloadHash: string; resultRef: string; state?: string } | undefined;
    /**
     * Writes the request's identity before its effect.
     *
     * `docs/run-lifecycle.md`: "Accepted control actions have durable identities before they
     * change execution." A row written after `#apply` cannot say so: a crash in between loses
     * the identity, the replay finds nothing, and the action runs a second time.
     */
    claim(entry: { requestId: string; actorId: string; payloadHash: string }): void;
    /** Records what the claimed request came to. */
    complete(requestId: string, entry: { state: string; resultRef: string }): void;
  };
}

/**
 * The states an execution cannot leave.
 *
 * Exported so a host-side module can ask the same question rather than keeping
 * its own copy: a second copy drifts the moment a state is added, and the copy
 * that is not updated silently treats the new state as non-terminal. The
 * application package keeps its own copy because it may not import host source;
 * that boundary is the reason, not an oversight.
 */
export const TERMINAL_STATES: ReadonlySet<ExecutionState> = new Set(["stopped", "completed", "failed", "interrupted"]);

const TERMINAL = TERMINAL_STATES;

export class ControlService {
  readonly #executions = new Map<string, ExecutionRecord>();
  readonly #pendingStarts = new Map<
    string,
    { executionId: string; generation: string; aboutMe: string; whither: string; prompt: string }
  >();
  readonly #requests = new Map<string, { payloadHash: string; outcome: ControlOutcome }>();
  readonly #options: ControlServiceOptions;

  constructor(options: ControlServiceOptions) {
    this.#options = options;
  }

  /** Registers host-owned state without creating pending work or replacing a live identity. */
  registerHostedExecution(record: { executionId: string; generation: string; state: ExecutionState; revision: number }): void {
    if (this.#executions.has(record.executionId)) {
      throw new ControlError("rejected_action", "The execution identity is already registered.");
    }
    this.#executions.set(record.executionId, {
      id: record.executionId, generation: record.generation, state: record.state, revision: record.revision,
    });
  }

  stateOf(executionId: string): ExecutionState | undefined {
    return this.#executions.get(executionId)?.state;
  }

  revisionOf(executionId: string): number | undefined {
    return this.#executions.get(executionId)?.revision;
  }

  generationOf(executionId: string): string | undefined {
    return this.#executions.get(executionId)?.generation;
  }

  /**
   * Records an accepted control action and returns its outcome.
   *
   * Asynchronous because a resume stops the generation it supersedes before it creates the
   * new one, and `docs/run-lifecycle.md` §Checkpoints makes that a real stop: "It then stops
   * that generation and creates a new one", with `:160` adding that "failures must not
   * partially activate a generation". A synchronous signature could only *request* the stop,
   * and a stop that was requested but had not settled would let the branch be constructed
   * while the source session was still writing the same native prefix.
   */
  async submit(request: ControlRequest): Promise<ControlOutcome> {
    const payloadHash = JSON.stringify({ actor: request.actor, action: request.action });
    const recorded = this.#requests.get(request.requestId) ?? this.#durableRequest(request.requestId);
    if (recorded !== undefined) {
      if (recorded.payloadHash !== payloadHash) {
        throw new ControlError(
          "request_payload_mismatch",
          `request ${request.requestId} was already used with a different payload`,
        );
      }
      return recorded.outcome;
    }

    // The identity is claimed first: everything after it is the effect the identity exists
    // to make replayable.
    this.#options.requests?.claim({
      requestId: request.requestId,
      actorId: request.actor.principalId,
      payloadHash,
    });
    // The claim is durable and precedes the effect, so an action that fails after claiming
    // must say what became of it. Without this the row stayed `claimed` forever and every
    // retry was answered `unresolved_request`: a refused resume left a request nobody could
    // resolve and an execution whose state no longer matched its request. `#apply` can now
    // throw after the claim — a resume awaits the superseded writer — so the disposition is
    // written on this path rather than assumed away.
    let outcome: ControlOutcome;
    try {
      // Read before the effect runs, not after it returns: `docs/run-lifecycle.md` §Session
      // listing makes a session's start "the instant the host accepted the action", and the
      // effect is the work that follows acceptance. Taking the clock after `#apply` would fold
      // the action's own duration into its start time.
      //
      // The row a start or fork writes later reads this stamp rather than calling the clock
      // again, so the recorded outcome and the durable row name the same instant and a replay
      // cannot re-date it.
      const acceptedAt = new Date().toISOString();
      outcome = { ...(await this.#apply(request)), acceptedAt };
    } catch (error) {
      // `failed` rather than `claimed`: nothing took effect, because `#apply` either did not
      // reach the effect or threw before publishing it.
      //
      // The refusal is recorded with its own code and message, not as a bare "not accepted".
      // `docs/host-connection-protocol.md` §Request lookup answers a repeated request with
      // "pending, completed or failed outcome, with safe error", and
      // `docs/run-lifecycle.md` §Control actions makes the repeated request return the
      // recorded outcome — so the recorded outcome has to be the refusal the first caller
      // saw. A shell naming neither would answer a retry with a success-shaped object and
      // leave the reason nowhere.
      const refusal = refusalOf(request.requestId, error);
      // A refusal can still have moved the execution. A resume stops the superseded
      // generation before it constructs the branch, so a construction failure leaves an
      // execution whose session is gone while its row still says `running` — a state that
      // names work which is not happening.
      //
      // Which state it lands in follows what was actually established. A confirmed stop is
      // `stopped`; `docs/run-lifecycle.md` §Execution states keeps an *unacknowledged* stop
      // at `stopping`, so a session that was detached while its writer was never confirmed
      // idle is recorded there rather than settled. Both advance the revision, because a
      // state change is a transition and a reader decides what it has not seen from it.
      if (request.action.kind === "resume") {
        const current = this.#executions.get(request.action.executionId);
        if (current !== undefined && !TERMINAL.has(current.state) && current.state !== "stopping") {
          const effect = refusal.effect;
          const stopped = effect?.supersededGenerationStopped === true;
          const detached = (effect as { supersededGenerationDetached?: boolean } | undefined)
            ?.supersededGenerationDetached === true;
          if (stopped) this.#moveTo(current, "stopped");
          else if (detached) this.#moveTo(current, "stopping");
        }
      }
      this.#options.requests?.complete(request.requestId, {
        state: "failed",
        resultRef: JSON.stringify(refusal),
      });
      throw error;
    }
    this.#requests.set(request.requestId, { payloadHash, outcome });
    this.#options.requests?.complete(request.requestId, {
      state: outcome.state,
      resultRef: JSON.stringify(outcome),
    });
    return outcome;
  }
  #durableRequest(requestId: string): { payloadHash: string; outcome: ControlOutcome } | undefined {
    const stored = this.#options.requests?.read(requestId);
    if (stored === undefined) return undefined;
    // A claimed row with no completed outcome is an action that may or may not have taken
    // effect before the process died. `docs/storage.md`: "A crash between an external effect
    // and its native result is preserved as an unresolved action, not inferred success." So
    // the replay is refused rather than re-run: re-running is the duplicate, and answering
    // the recorded state would be the inferred success.
    if (stored.state === "claimed") {
      throw new ControlError(
        "unresolved_request",
        `request ${requestId} was accepted but its outcome was never recorded; it stays unresolved`,
      );
    }
    if (stored.state === "failed") {
      // A refused request is refused again, with the same code and message. Returning the
      // stored payload as an outcome would present a refusal as an acceptance.
      const refusal = JSON.parse(stored.resultRef) as { code?: unknown; message?: unknown };
      if (typeof refusal.code === "string" && typeof refusal.message === "string") {
        throw new ControlError(refusal.code as ControlFailureCode, refusal.message);
      }
      throw new ControlError("rejected_action", `request ${requestId} was refused and its reason was not recorded`);
    }
    return { payloadHash: stored.payloadHash, outcome: JSON.parse(stored.resultRef) as ControlOutcome };
  }

  async #apply(request: ControlRequest): Promise<ControlOutcome> {
    const { action } = request;

    if (action.kind === "start") {
      // Activation resolves both inputs for the authenticated principal before any
      // work is submitted; a missing or unauthorized input prevents activation.
      const inputs: string[] = [];
      for (const reference of [action.aboutMeRef, action.whitherRef]) {
        const content = this.#options.readInput(reference, request.actor.principalId);
        if (content === undefined) {
          throw new ControlError("unreadable_input", `input is not readable: ${reference}`);
        }
        inputs.push(content);
      }
      const id = randomUUID();
      this.#executions.set(id, { id, state: "running", revision: 1, generation: "1" });
      // The resolved inputs are kept so the caller can start the work after it has
      // recorded the execution row: a session that writes an event before the row
      // exists would fail the foreign key.
      this.#pendingStarts.set(id, {
        executionId: id,
        generation: "1",
        aboutMe: inputs[0]!,
        whither: inputs[1]!,
        prompt: action.prompt ?? "",
      });
      return { requestId: request.requestId, accepted: true, state: "running", executionId: id, revision: 1 };
    }

    const execution = this.#executions.get(action.executionId);
    if (execution === undefined) {
      throw new ControlError("unknown_execution", `unknown execution: ${action.executionId}`);
    }
    if (request.expectedRevision !== undefined && request.expectedRevision !== execution.revision) {
      throw new ControlError(
        "revision_conflict",
        `expected revision ${request.expectedRevision} but the execution is at ${execution.revision}`,
      );
    }

    switch (action.kind) {
      case "wake": {
        // A stopping execution stays stopping until it terminates or acknowledges
        // settlement; wake must not undo a stop.
        if (TERMINAL.has(execution.state) || execution.state === "stopping") {
          throw new ControlError("rejected_action", `a ${execution.state} execution rejects wake`);
        }
        // The prompt is the point of the action: "on a running execution queues a follow-up
        // at the next delivery boundary; on a waiting execution it activates work"
        // (`docs/run-lifecycle.md` §Lifecycle). Dropping it moved a state and delivered
        // nothing, which reads to the caller as a resumed run.
        const delivered = this.#options.deliver?.(
          execution.id,
          action.prompt,
          execution.state === "waiting" ? "activate" : "follow_up",
        );
        this.#moveTo(execution, "running");
        return {
          ...this.#outcome(request, execution),
          ...(delivered === undefined ? {} : { delivered }),
        };
      }
      case "stop": {
        if (TERMINAL.has(execution.state) || execution.state === "stopping") {
          throw new ControlError("rejected_action", `a ${execution.state} execution cannot be stopped again`);
        }
        // The transition comes first, then the cancellation. A cancellation may settle
        // synchronously — an idle execution has nothing to abort, so the driver calls
        // `settleStop` immediately — and `settleStop` returns early unless the state is
        // already `stopping`. Asking for cancellation while still `running` therefore left
        // an idle execution at `stopping` forever, and no later event could move it.
        this.#moveTo(execution, "stopping");
        // Stop disables new deliveries and child launches before it requests
        // cancellation, so nothing new starts while the stop is settling.
        this.#options.invalidateDeliveries?.(execution.id, execution.generation);
        this.#options.cancelOwnedWork?.(execution.id);
        return this.#outcome(request, execution);
      }
      case "resume": {
        this.#options.preflightResume?.(execution.id, action.checkpointId, request.actor);
        // The branch is built before anything moves. `docs/run-lifecycle.md`
        // §Checkpoints: "The host resolves the retained native snapshot and uses its
        // SessionManager's `createBranchedSession(resumeEntryId)`." A resume with no
        // branch is not a resume, so it is refused here rather than after the
        // revision has already advanced.
        const branch = await this.#resumeBranch(execution.id, action.checkpointId, request.actor, execution.revision);
        // The superseded generation's pending deliveries are invalidated, not
        // deleted: they stay inspectable but can no longer be delivered.
        this.#options.invalidateDeliveries?.(execution.id, execution.generation);
        // The generation moves first: the durable row records which generation the new
        // state belongs to, and writing the old one would name a branch the row does not
        // hold.
        execution.generation = String(Number(execution.generation) + 1);
        this.#moveTo(execution, "running");
        this.#options.publishGeneration?.(execution.id, execution.generation, branch);
        return this.#outcome(request, execution);
      }
      case "fork": {
        const forked = await this.#forkExecution(execution.id, action, request.actor);
        // The Fork is an independently identified execution: its own session, control
        // revision and state, and no parent-result slot. Registering it here is what
        // makes its later stop/resume ordinary.
        this.#executions.set(forked.executionId, {
          id: forked.executionId,
          state: "running",
          revision: 1,
          generation: "1",
        });
        // The row is a record, not work: the session has to be opened or the caller waits
        // on an execution that will never do anything.
        this.#options.startForked?.({
          executionId: forked.executionId,
          question: action.question,
          direction: forked.direction,
          ...(forked.branchSessionPath === undefined ? {} : { branchSessionPath: forked.branchSessionPath }),
        });
        return {
          requestId: request.requestId,
          accepted: true,
          state: "running",
          executionId: forked.executionId,
          revision: 1,
          direction: forked.direction,
        };
      }
    }
  }

  /**
   * Runs the checkpoint service's resume, reporting its refusal as a refused action.
   *
   * The two error types are not the same thing to a caller: `CheckpointError` carries
   * the contract's own code (`initial_not_resumable`), and a control refusal carries
   * `rejected_action`. Crossing that boundary without translating would report a
   * refused resume as an internal failure and a caller would retry it.
   */
  async #resumeBranch(
    executionId: string,
    checkpointId: string,
    actor: ControlActor,
    currentRevision: number,
  ): Promise<{ branchSessionPath: string; continuationRef?: string }> {
    const resume = this.#options.resumeCheckpoint;
    if (resume === undefined) {
      // No checkpoint service is composed, so nothing can say whether this checkpoint
      // is resumable. That is a refusal, not permission.
      throw new ControlError("rejected_action", "no checkpoint service is configured; the resume cannot start");
    }
    try {
      return await resume(executionId, checkpointId, actor, currentRevision);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The refusal is re-reported at the control level, but what it already did has to
      // survive the translation: `ControlError` is the caller's vocabulary, and the effect is
      // the caller's record of what changed. Dropping it here is why a construction failure
      // left the execution `running` after its session was stopped — the flag the checkpoint
      // service set never reached the code that records state.
      const effect = (error as { effect?: RefusalEffect }).effect;
      throw new ControlError("rejected_action", message, effect);
    }
  }

  /** Runs the checkpoint service's fork, reporting a refusal as a refused action. */
  async #forkExecution(
    executionId: string,
    action: { checkpointId: string; question: string; direction?: "retain_task" | "release_task" },
    actor: ControlActor,
  ): Promise<{ executionId: string; direction: "retain_task" | "release_task"; branchSessionPath?: string }> {
    const fork = this.#options.forkCheckpoint;
    if (fork === undefined) {
      // No checkpoint service: nothing can say whether this is an initial checkpoint or
      // build the session a continuation fork needs. That is a refusal.
      throw new ControlError("rejected_action", "no checkpoint service is configured; the fork cannot start");
    }
    try {
      return await fork(executionId, action.checkpointId, actor, {
        question: action.question,
        ...(action.direction === undefined ? {} : { direction: action.direction }),
      });
    } catch (error) {
      // The checkpoint codes are the contract's, and crossing this boundary without
      // translating would report a refused fork as an internal failure.
      throw new ControlError("rejected_action", error instanceof Error ? error.message : String(error));
    }
  }

  #outcome(request: ControlRequest, execution: ExecutionRecord): ControlOutcome {
    return {
      requestId: request.requestId,
      accepted: true,
      state: execution.state,
      executionId: execution.id,
      revision: execution.revision,
    };
  }

  /**
   * Records that an execution is waiting for input or a recorded condition.
   *
   * `waiting` means work can continue, not that the goal is complete, so it is a
   * lifecycle transition and advances the control revision.
   */
  recordWaiting(executionId: string): void {
    const execution = this.#require(executionId);
    if (TERMINAL.has(execution.state) || execution.state === "stopping") return;
    this.#moveTo(execution, "waiting");
  }

  /** Records a progress event without advancing the control revision. */
  recordProgress(executionId: string, _kind: string): void {
    this.#require(executionId);
    // Progress is observable but is not a control transition.
  }

  /**
   * Settles a stop request once the execution has terminated or acknowledged
   * settlement.
   *
   * An unknown execution is an error: a lost settlement would leave the
   * execution reported as `stopping` forever.
   */
  /**
   * Moves an execution to a state and reports it durably.
   *
   * One place rather than six: every transition in this service goes through here, so a
   * host that restarts reads the state the previous process actually reached. The
   * in-memory move happens first only because `persistExecution` reads the row it is
   * asked to write; the durable write is not deferred.
   */
  #moveTo(execution: ExecutionRecord, state: ExecutionState): void {
    execution.state = state;
    execution.revision += 1;
    this.#options.persistExecution?.(execution.id, execution.state, execution.revision, execution.generation);
  }

  /** Records a stop request, which is `stopping` until the work confirms it. */
  settleStop(executionId: string): void {
    const execution = this.#require(executionId);
    if (execution.state !== "stopping") return;
    this.#moveTo(execution, "stopped");
  }

  /** Records a terminal state reached by the execution itself. */
  settleExecution(executionId: string, state: ExecutionState): void {
    this.#moveTo(this.#require(executionId), state);
  }

  /** A host loss without a reconciled completion record is `interrupted`. */
  recordHostLoss(executionId: string): void {
    const execution = this.#require(executionId);
    if (TERMINAL.has(execution.state)) return;
    this.#moveTo(execution, "interrupted");
  }

  /** Records a failure that has no reconciled completion record. */
  recordFailure(executionId: string): void {
    this.settleExecution(executionId, "failed");
  }

  /**
   * Starts the work an accepted `start` describes.
   *
   * Called by the caller after it has recorded the execution row, not from
   * `submit`: a session that writes an event before the row exists would fail the
   * foreign key. Returns false when the execution has no pending start, which is
   * the case for a replayed request.
   */
  startPending(executionId: string): boolean {
    const pending = this.#pendingStarts.get(executionId);
    if (pending === undefined) return false;
    this.#pendingStarts.delete(executionId);
    this.#options.startExecution?.(pending);
    return true;
  }

  #require(executionId: string): ExecutionRecord {
    const execution = this.#executions.get(executionId);
    if (execution === undefined) {
      throw new ControlError("unknown_execution", `unknown execution: ${executionId}`);
    }
    return execution;
  }
}
