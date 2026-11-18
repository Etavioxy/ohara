/**
 * Manages recursive invocations.
 *
 * One invocation owns one child session and one result slot. The slot settles
 * once and returns as the parent tool result. A completed invocation is not
 * proof that its caller's goal is complete.
 *
 * After a host restart the old tool callback no longer exists; a persisted
 * result is delivered to the reconstructed caller as ordinary follow-up input,
 * never as an unpaired native tool result.
 *
 * A reservation is refunded on every path that does not launch, so a failed
 * profile resolution cannot quietly shrink the tree's remaining budget.
 */

import { createHash, randomUUID } from "node:crypto";
import { LimitError, RecursionLimits, type RecursionLimitConfig, type Reservation } from "./limits.js";

export interface InvocationRequest {
  requestId: string;
  callerExecutionId: string;
  task: string;
  modelProfileRef: string;
  selectedMaterialRefs: string[];
  requestedScopeRef: string;
  reuseAssessmentRef?: string;
  requiredCapabilities?: string[];
  /**
   * The tool call this invocation answers.
   *
   * `docs/storage.md` §Schema makes the column non-null: a persisted invocation
   * that cannot name the call it belongs to cannot be paired with a native tool
   * result after a restart, which is the whole reason the row exists.
   */
  parentToolCallId: string;
}

export interface InvocationResult {
  invocationId: string;
  /**
   * What became of the call.
   */
  outcome: "completed" | "limited" | "cancelled" | "failed";
  reportRef?: string;
  probeRecordRefs: string[];
  /**
   * The supported findings a `reuse` outcome adopted.
   *
   * `docs/probe-retrieval.md` §Adoption records keeps these apart from Probe
   * records: adoption stores "`(probeId, revision)`, finding references, and the
   * resulting report/output reference". A finding reference names a claim inside
   * a record, so reporting one as a `probeRecordRef` would cite a record that
   * does not exist under that identity.
   */
  supportedFindingRefs?: string[];
  unresolved: string[];
  error?: { code: string; message: string };
}

export interface ResolvedProfile {
  profileId: string;
  provider: string;
  model: string;
  capabilities: string[];
}

export interface ChildLaunch {
  childExecutionId: string;
  reportRef?: string;
  probeRecordRefs: string[];
  unresolved: string[];
}

export interface RlmRuntimeOptions {
  limits: RecursionLimitConfig;
  resolveProfile(profileRef: string): ResolvedProfile;
  /**
   * Resolves the caller's own scope reference.
   *
   * The caller's authority is read from its execution identity, not from the
   * request: a request that named its own authority could widen it.
   */
  callerScopeOf(callerExecutionId: string): string | undefined;
  /** Intersects the caller's authority with the requested scope; throws when it would widen. */
  intersectScope(callerScopeRef: string, requestedScopeRef: string): string;
  /**
   * The persisted ancestor chain of an execution.
   *
   * Depth comes from the durable parent chain, not from a field the model can
   * fill in.
   */
  parentChainOf(callerExecutionId: string): string[];
  launchChild(
    request: InvocationRequest & { depth: number; scopeRef: string; supportedFindings: string[] },
  ): Promise<ChildLaunch>;
  /**
   * Persists an invocation record so a restart can reconcile it.
   *
   * Called for the states that carry no result payload: the pending row written
   * before the launch, and the child identity learned when it is launched.
   */
  recordInvocation?(record: InvocationRecord): void;
  /**
   * Persists a settled state, after its result payload is durable.
   *
   * `docs/rlm-runtime.md` §Invocation Interface has `finish` "stage" the result,
   * and reconciliation "delivers a persisted result to the reconstructed
   * caller": a row that says settled must carry a reference that resolves, so
   * the payload is published before the row is written. A publish that fails
   * fails the settlement, leaving the row at its last pending state for
   * reconciliation instead of a settled row nothing can deliver.
   */
  settleInvocation?(record: InvocationRecord): Promise<void>;
  /**
   * Reads a persisted invocation by its request identity.
   *
   * `docs/rlm-runtime.md` §Invocation Interface: "After host restart, the old
   * tool callback no longer exists. Reconciliation ... delivers a persisted
   * result to the reconstructed caller as ordinary follow-up input." A runtime
   * that only consulted its own map would launch a second child for a request
   * the previous process had already run.
   */
  findInvocation?(requestId: string): InvocationRecord | undefined;
  /**
   * Resolves the reuse assessment a caller recorded before expanding an inquiry.
   *
   * `docs/rlm-runtime.md` §Invocation Interface: "Before expanding an unresolved
   * inquiry, the calling Agent searches retained Probes and assesses reuse
   * through [probe-retrieval]. It passes the assessment reference and supported
   * findings when supplementation or new investigation is required; a
   * direct-reuse result needs no new child."
   *
   * `supportedFindings` is what a `reuse` outcome adopts, and
   * `docs/probe-retrieval.md` §Reuse Decision Harness says "`reuse` names the
   * supported findings adopted for the request" — the assessment reference is
   * not one of them. `undefined` means the reference names no assessment the
   * host holds, which is refused rather than treated as a fresh inquiry.
   */
  reuseAssessmentOf?(reference: string):
    | { outcome: "reuse" | "supplement" | "investigate_new"; supportedFindings: string[] }
    | undefined;
}

export type InvocationState = "pending" | "settled" | "cancelled" | "retained" | "failed";

export interface InvocationRecord {
  invocationId: string;
  requestId: string;
  callerExecutionId: string;
  childExecutionId?: string;
  depth: number;
  state: InvocationState;
  /** The tool call this invocation answers; a restart pairs its result with it. */
  parentToolCallId: string;
  /**
   * A digest of the request's payload.
   *
   * `docs/run-lifecycle.md` §Control actions: "A repeated request ID with the
   * same payload returns the recorded outcome; reuse with a different payload
   * fails." The caller identity alone cannot tell those apart.
   */
  payloadHash: string;
  /** The resolved provider, model and settings the call ran under. */
  profile?: ResolvedProfile;
  /** The reuse assessment the caller recorded before expanding the inquiry. */
  reuseAssessmentRef?: string;
  result?: InvocationResult;
}

export class RlmError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RlmError";
    this.code = code;
  }
}

/** States in which a result slot has already been decided. */
const DECIDED: ReadonlySet<InvocationState> = new Set(["settled", "retained", "failed", "cancelled"]);

const INVOCATION_STATES: ReadonlySet<string> = new Set<InvocationState>([
  "pending",
  "settled",
  "cancelled",
  "retained",
  "failed",
]);

/**
 * Reads a persisted state, refusing one this runtime does not define.
 *
 * `docs/rlm-runtime.md` §Invocation Interface: reconciliation delivers a
 * persisted result to the reconstructed caller. A stored string that is not one
 * of the runtime's states names no protocol position, so adopting it would let a
 * corrupt or older row be treated as a decided slot. It is refused here rather
 * than asserted into the union at the call site.
 */
export function invocationStateOf(value: string): InvocationState {
  if (!INVOCATION_STATES.has(value)) {
    throw new RlmError("reconciliation_pending", `the persisted invocation state is not one this runtime defines: ${value}`);
  }
  return value as InvocationState;
}

export class RlmRuntime {
  readonly #options: RlmRuntimeOptions;
  readonly #limits: RecursionLimits;
  readonly #invocations = new Map<string, InvocationRecord>();
  readonly #invocationIdByRequest = new Map<string, string>();
  /**
   * Invocations adopted from the store rather than started by this process.
   *
   * An adopted `pending` record is work the previous process had already begun.
   * Launching it again would run the child twice, so `invoke` refuses it rather
   * than treating it as a fresh request.
   */
  readonly #adopted = new Set<string>();
  readonly #supersededCallers = new Set<string>();
  readonly #queuedWorkByInvocation = new Map<string, number>();
  readonly #waitingForPermit = new Map<number, (admitted: boolean) => void>();

  constructor(options: RlmRuntimeOptions) {
    this.#options = options;
    this.#limits = new RecursionLimits(options.limits);
  }

  get limits(): RecursionLimits {
    return this.#limits;
  }

  invocations(): InvocationRecord[] {
    return [...this.#invocations.values()];
  }

  /**
   * Starts an invocation without waiting for its child.
   *
   * A repeated request ID returns the recorded invocation only when the same
   * caller asks with the same payload. Keying on the request ID alone would let
   * one caller read another's invocation and its result by reusing the ID, and
   * `docs/run-lifecycle.md` §Control actions says "A repeated request ID with the
   * same payload returns the recorded outcome; reuse with a different payload
   * fails."
   */
  begin(request: InvocationRequest): InvocationRecord {
    const payloadHash = payloadHashOf(request);
    const existingId = this.#invocationIdByRequest.get(request.requestId);
    if (existingId !== undefined) {
      const existing = this.#invocations.get(existingId);
      if (existing !== undefined && existing.callerExecutionId === request.callerExecutionId) {
        if (existing.payloadHash !== payloadHash) {
          throw new RlmError(
            "request_id_conflict",
            `request ${request.requestId} was already used with a different payload`,
          );
        }
        return existing;
      }
      throw new RlmError(
        "request_id_conflict",
        `request ${request.requestId} belongs to another caller`,
      );
    }

    // A request the previous process already ran is adopted rather than started
    // again. Without this a restart would launch a second child for the same
    // request, which is the duplicate side effect the persisted row exists to
    // prevent.
    const persisted = this.#options.findInvocation?.(request.requestId);
    if (persisted !== undefined) {
      if (persisted.callerExecutionId !== request.callerExecutionId) {
        throw new RlmError(
          "request_id_conflict",
          `request ${request.requestId} belongs to another caller`,
        );
      }
      // The same caller reusing an id for a different task, profile or scope is
      // a different request, and adopting it would return a result the caller
      // never asked for.
      if (persisted.payloadHash !== payloadHash) {
        throw new RlmError(
          "request_id_conflict",
          `request ${request.requestId} was already used with a different payload`,
        );
      }
      this.#invocations.set(persisted.invocationId, persisted);
      this.#invocationIdByRequest.set(request.requestId, persisted.invocationId);
      this.#adopted.add(persisted.invocationId);
      return persisted;
    }

    const record: InvocationRecord = {
      invocationId: randomUUID(),
      requestId: request.requestId,
      callerExecutionId: request.callerExecutionId,
      depth: this.#limits.depthOf(this.#options.parentChainOf(request.callerExecutionId)),
      state: "pending",
      parentToolCallId: request.parentToolCallId,
      payloadHash,
      ...(request.reuseAssessmentRef === undefined ? {} : { reuseAssessmentRef: request.reuseAssessmentRef }),
    };
    this.#invocations.set(record.invocationId, record);
    this.#invocationIdByRequest.set(request.requestId, record.invocationId);
    // Persisted before the launch, not after it: a record written once the child
    // has run cannot stop a restart from launching a second one, because the
    // restart has nothing to reconcile against until the first launch returns.
    this.#options.recordInvocation?.(record);
    return record;
  }

  /**
   * Records the child an invocation launched.
   *
   * `invoke` sets this when the child is launched; the seam exists so a caller
   * that launches children out of band can still make the ownership chain
   * visible to cancellation.
   */
  linkChild(invocationId: string, childExecutionId: string): void {
    const record = this.#invocations.get(invocationId);
    if (record === undefined) {
      throw new RlmError("unknown_invocation", `unknown invocation: ${invocationId}`);
    }
    record.childExecutionId = childExecutionId;
    // The child identity is what cancellation propagates over after a restart,
    // so it is persisted when it is learned rather than at settlement.
    this.#options.recordInvocation?.(record);
  }

  /**
   * Invokes a child and returns its result to the caller.
   *
   * A repeated request ID returns the recorded result instead of launching a
   * second child.
   */
  async invoke(request: InvocationRequest): Promise<InvocationResult> {
    const record = this.begin(request);
    if (record.result !== undefined) {
      return record.result;
    }

    // An adopted record whose slot is already decided is not launched again.
    // `docs/rlm-runtime.md` §Invocation Interface: "After host restart, the old
    // tool callback no longer exists. Reconciliation ... delivers a persisted
    // result to the reconstructed caller as ordinary follow-up input." The
    // result itself is delivered by reconciliation; what matters here is that
    // the child is not started a second time.
    if (DECIDED.has(record.state)) {
      return (
        record.result ?? {
          invocationId: record.invocationId,
          // A decided row whose result cannot be resolved is not a completion to
          // synthesize: the work happened, but its recorded outcome is not
          // deliverable. Reporting `completed` would hand the caller a result it
          // never received, and a pending answer would wait for a reconciliation
          // nothing will perform.
          outcome: "failed",
          probeRecordRefs: [],
          unresolved: [],
          error: {
            code: "result_unavailable",
            message: "the recorded result for this invocation is unavailable",
          },
        }
      );
    }

    // An adopted record that is still `pending` splits on whether its child ever
    // launched. The row is persisted before the launch, so a pending row with no
    // child identity is a launch the previous process never reached: running it
    // now cannot repeat a side effect, because nothing ran. A pending row with a
    // child identity is work whose child ran and died with the process — its
    // result was never staged, so there is nothing to deliver, and launching a
    // second child would repeat the side effects the first one had.
    if (this.#adopted.has(record.invocationId)) {
      if (record.childExecutionId !== undefined) {
        return this.#decide(record, {
          invocationId: record.invocationId,
          outcome: "failed",
          probeRecordRefs: [],
          unresolved: [],
          error: {
            code: "child_work_lost",
            message: "the invocation's child ran before the restart and its result did not survive",
          },
        });
      }
      // The launch never happened, so the adopted record proceeds down the
      // ordinary launch path below: the child identity is learned when the new
      // child is linked, and the row keeps saying `pending` until the slot is
      // decided.
    }

    // A superseded generation that could still launch would keep acting after
    // the host replaced it. The retention rule governs work that already ran, so
    // it is checked before the reservation rather than after the launch.
    if (this.#supersededCallers.has(request.callerExecutionId)) {
      return this.#decide(record, {
        invocationId: record.invocationId,
        outcome: "failed",
        probeRecordRefs: [],
        unresolved: [],
        error: { code: "superseded_caller", message: "the caller's generation was superseded" },
      });
    }

    // A recorded reuse assessment is consumed here rather than only stored. A
    // `reuse` outcome means the retained findings answer the request, so no
    // child is launched: `docs/rlm-runtime.md` §Invocation Interface, "a
    // direct-reuse result needs no new child". A reference the host cannot
    // resolve is refused, because an unreadable assessment is not a fresh
    // inquiry.
    //
    // A `supplement` or `investigate_new` outcome does launch, and the contract
    // says the caller "passes the assessment reference and supported findings
    // when supplementation or new investigation is required". The findings are
    // therefore carried into the launch: a child that received only the task
    // would re-derive analysis the caller had already established, and could
    // contradict it without knowing it existed.
    let supportedFindings: string[] = [];
    if (request.reuseAssessmentRef !== undefined) {
      const assessment = this.#options.reuseAssessmentOf?.(request.reuseAssessmentRef);
      if (assessment === undefined) {
        return this.#decide(record, {
          invocationId: record.invocationId,
          outcome: "failed",
          probeRecordRefs: [],
          unresolved: [],
          error: {
            code: "unknown_reuse_assessment",
            message: `the reuse assessment does not resolve: ${request.reuseAssessmentRef}`,
          },
        });
      }
      if (assessment.outcome === "reuse") {
        return this.#decide(record, {
          invocationId: record.invocationId,
          outcome: "completed",
          // A reuse adopts findings, not records. `docs/probe-retrieval.md`
          // §Adoption records stores "`(probeId, revision)`, finding references,
          // and the resulting report/output reference" as three separate things,
          // so the findings go in their own field rather than into the one that
          // names Probe records.
          probeRecordRefs: [],
          supportedFindingRefs: [...assessment.supportedFindings],
          unresolved: [],
        });
      }
      supportedFindings = [...assessment.supportedFindings];
    }

    let reservation: Reservation;
    try {
      reservation = this.#limits.reserve({ depth: record.depth });
    } catch (error) {
      if (error instanceof LimitError) {
        return this.#decide(record, {
          invocationId: record.invocationId,
          outcome: "limited",
          probeRecordRefs: [],
          unresolved: error.unresolved,
        });
      }
      throw error;
    }

    let scopeRef: string;
    try {
      const profile = this.#options.resolveProfile(request.modelProfileRef);
      record.profile = profile;
      const required = request.requiredCapabilities ?? [];
      const missing = required.filter((capability) => !profile.capabilities.includes(capability));
      if (missing.length > 0) {
        throw new RlmError("missing_capability", `the profile lacks ${missing.join(", ")}`);
      }
      const callerScopeRef = this.#options.callerScopeOf(request.callerExecutionId);
      if (callerScopeRef === undefined) {
        throw new RlmError("unknown_caller", `the caller has no resolvable scope: ${request.callerExecutionId}`);
      }
      scopeRef = this.#options.intersectScope(callerScopeRef, request.requestedScopeRef);
    } catch (error) {
      // Every path that does not launch refunds its reservation.
      this.#limits.cancelReservation(reservation);
      const code = error instanceof RlmError ? error.code : "launch_rejected";
      const message = error instanceof Error ? error.message : String(error);
      return this.#decide(record, {
        invocationId: record.invocationId,
        outcome: "failed",
        probeRecordRefs: [],
        unresolved: [],
        error: { code, message },
      });
    }

    try {
      this.#limits.launch(reservation);
    } catch (error) {
      if (!(error instanceof LimitError) || error.reason !== "concurrency") {
        this.#limits.cancelReservation(reservation);
        if (error instanceof LimitError) {
          return this.#decide(record, {
            invocationId: record.invocationId,
            outcome: "limited",
            probeRecordRefs: [],
            unresolved: error.unresolved,
          });
        }
        throw error;
      }

      // At concurrency capacity the contract waits rather than refusing: a
      // launch that could run once a permit frees is queued, cancellable, and
      // rechecked against the limits and the caller's scope before it starts.
      // The reservation is refunded while the work waits, because a reservation
      // that has not launched is not a child the tree has spawned.
      this.#limits.cancelReservation(reservation);
      const queued = this.#limits.enqueue({ depth: record.depth });
      this.#queuedWorkByInvocation.set(record.invocationId, queued.id);
      try {
        const admitted = await this.#awaitPermit(queued.id);
        if (!admitted) {
          return this.#decide(record, {
            invocationId: record.invocationId,
            outcome: "cancelled",
            probeRecordRefs: [],
            unresolved: [],
          });
        }
      } finally {
        this.#queuedWorkByInvocation.delete(record.invocationId);
      }

      // Rechecked after the wait: the caller's authority may have narrowed while
      // the invocation queued, and scope is intersected again against what the
      // caller holds now.
      try {
        const callerScopeRef = this.#options.callerScopeOf(request.callerExecutionId);
        if (callerScopeRef === undefined) {
          throw new RlmError("unknown_caller", `the caller has no resolvable scope: ${request.callerExecutionId}`);
        }
        scopeRef = this.#options.intersectScope(callerScopeRef, request.requestedScopeRef);
      } catch (error) {
        this.#limits.complete();
        const code = error instanceof RlmError ? error.code : "launch_rejected";
        const message = error instanceof Error ? error.message : String(error);
        return this.#decide(record, {
          invocationId: record.invocationId,
          outcome: "failed",
          probeRecordRefs: [],
          unresolved: [],
          error: { code, message },
        });
      }
    }

    // The child runs under its own permit; the caller keeps its own while it
    // awaits the child's result. Releasing the caller's permit here would make
    // the concurrency limit unreachable, because every launch would immediately
    // refund the permit it just took. The permit is released only when the child
    // itself waits for its own descendants, which is the child's own decision.
    try {
      const child = await this.#options.launchChild({
        ...request,
        depth: record.depth,
        scopeRef,
        // The findings the assessment already supports travel with the launch,
        // so a supplementing child builds on them instead of re-deriving them.
        supportedFindings,
      });
      record.childExecutionId = child.childExecutionId;
      return this.#decide(record, {
        invocationId: record.invocationId,
        outcome: "completed",
        ...(child.reportRef === undefined ? {} : { reportRef: child.reportRef }),
        probeRecordRefs: child.probeRecordRefs,
        unresolved: child.unresolved,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.#decide(record, {
        invocationId: record.invocationId,
        outcome: "failed",
        probeRecordRefs: [],
        unresolved: [],
        error: { code: "child_launch_failed", message },
      });
    } finally {
      // A finished child releases its permit, and the permit is what a queued
      // invocation has been waiting for.
      const admitted = this.#limits.complete();
      if (admitted !== undefined) this.#admitQueued(admitted);
    }
  }

  /** Wakes the waiter for a queued entry the limits just admitted. */
  #admitQueued(queuedId: number): void {
    const settle = this.#waitingForPermit.get(queuedId);
    if (settle === undefined) return;
    this.#waitingForPermit.delete(queuedId);
    settle(true);
  }

  /**
   * Cancels an invocation and everything it owns, including queued work.
   *
   * A queued invocation owns no child yet, so cancellation has to reach its
   * wait: a cancelled entry settles the caller's slot as cancelled instead of
   * leaving it waiting for a permit that will never come.
   */
  #cancelQueuedFor(invocationId: string): void {
    const queuedId = this.#queuedWorkByInvocation.get(invocationId);
    if (queuedId === undefined) return;
    this.#limits.cancelQueued(queuedId);
    const settle = this.#waitingForPermit.get(queuedId);
    if (settle !== undefined) {
      this.#waitingForPermit.delete(queuedId);
      settle(false);
    }
  }

  /**
   * Reads an invocation, for its caller only.
   *
   * The caller is required rather than optional: an optional ownership check is
   * skipped by every caller that omits it, which is how `cancel`, `settle` and
   * `finishWithoutResult` used to reach any invocation.
   */
  status(invocationId: string, callerExecutionId: string): InvocationRecord {
    const record = this.#invocations.get(invocationId);
    if (record === undefined) {
      throw new RlmError("unknown_invocation", `unknown invocation: ${invocationId}`);
    }
    if (record.callerExecutionId !== callerExecutionId) {
      throw new RlmError("not_owned", "an invocation is addressable only by its caller");
    }
    return record;
  }

  /**
   * Cancels an invocation and every invocation it owns.
   *
   * Cancellation propagates through the recorded caller chain, so a cancelled
   * parent does not leave its descendants running.
   */
  async cancel(invocationId: string, callerExecutionId: string): Promise<InvocationRecord> {
    const record = this.status(invocationId, callerExecutionId);
    const cancelled = await this.#cancelOne(record);
    await this.#cancelDescendantsOf(record);
    return cancelled;
  }

  /**
   * Cancels every invocation reachable from `record` through the caller chain.
   *
   * The chain is walked to its end rather than one level: a grandchild whose
   * caller is the child is still owned by the cancelled invocation, and leaving
   * it running would let a cancelled subtree keep producing effects.
   */
  async #cancelDescendantsOf(record: InvocationRecord): Promise<void> {
    const owned = [...this.#invocations.values()].filter(
      (candidate) => candidate.callerExecutionId === record.childExecutionId,
    );
    for (const candidate of owned) {
      await this.#cancelOne(candidate);
      await this.#cancelDescendantsOf(candidate);
    }
  }

  async #cancelOne(record: InvocationRecord): Promise<InvocationRecord> {
    if (DECIDED.has(record.state)) return record;
    this.#cancelQueuedFor(record.invocationId);
    record.state = "cancelled";
    record.result = {
      invocationId: record.invocationId,
      outcome: "cancelled",
      probeRecordRefs: [],
      unresolved: [],
    };
    await this.#options.settleInvocation?.(record);
    return record;
  }

  /** Marks a caller generation as superseded; late results are retained, not settled. */
  supersedeCaller(callerExecutionId: string): void {
    this.#supersededCallers.add(callerExecutionId);
  }

  /**
   * Settles a result slot once.
   *
   * A superseded caller keeps the result for inspection but does not settle it,
   * and an already decided slot is never rewritten.
   */
  async settle(invocationId: string, callerExecutionId: string, result: Partial<InvocationResult>): Promise<InvocationRecord> {
    const record = this.status(invocationId, callerExecutionId);
    if (DECIDED.has(record.state)) return record;

    const settled: InvocationResult = {
      invocationId,
      outcome: result.outcome ?? "completed",
      probeRecordRefs: result.probeRecordRefs ?? [],
      unresolved: result.unresolved ?? [],
      ...(result.reportRef === undefined ? {} : { reportRef: result.reportRef }),
      ...(result.error === undefined ? {} : { error: result.error }),
    };

    if (this.#supersededCallers.has(record.callerExecutionId)) {
      // The result is held before the state moves: a persistence failure leaves
      // the record pending-with-result, which a retry reads instead of
      // launching a second child, while the durable row stays pending for the
      // restart's own reconciliation.
      record.result = settled;
      await this.#options.settleInvocation?.({ ...record, state: "retained" });
      record.state = "retained";
      return record;
    }

    record.result = settled;
    // A settled slot is what a restart delivers to the reconstructed caller, so
    // it is persisted here rather than only when the invocation failed. The
    // state moves to `settled` only after the write succeeds: a persistence
    // failure leaves the record pending-with-result — the retry returns the
    // held result instead of launching a second child, and the durable row
    // stays pending for the restart's reconciliation.
    await this.#options.settleInvocation?.({ ...record, state: "settled" });
    record.state = "settled";
    return record;
  }

  /** A turn that ends without a valid result records `failed` with `missing_result`. */
  async finishWithoutResult(
    invocationId: string,
    callerExecutionId: string,
    partial?: { reportRef?: string; unresolved?: string[] },
  ): Promise<InvocationRecord> {
    const record = this.status(invocationId, callerExecutionId);
    if (DECIDED.has(record.state)) return record;
    await this.#decide(record, {
      invocationId,
      outcome: "failed",
      probeRecordRefs: [],
      unresolved: partial?.unresolved ?? [],
      ...(partial?.reportRef === undefined ? {} : { reportRef: partial.reportRef }),
      error: { code: "missing_result", message: "the turn ended without a valid result" },
    });
    return record;
  }

  /**
   * Waits until the queued work may start, or reports that it was cancelled.
   *
   * The wait is not a poll: a permit released by a finishing child admits the
   * oldest queued entry, and its waiter is woken with the answer. A cancelled
   * entry is woken with `false` so the caller's slot settles as cancelled rather
   * than hanging on a permit that will never come.
   */
  async #awaitPermit(queuedId: number): Promise<boolean> {
    const admitted = this.#limits.dequeueSpecific(queuedId);
    if (admitted !== undefined) return true;

    const decision = await new Promise<boolean>((settle) => {
      this.#waitingForPermit.set(queuedId, settle);
    });
    return decision;
  }

  async #decide(record: InvocationRecord, result: InvocationResult): Promise<InvocationResult> {
    if (!DECIDED.has(record.state)) {
      // The result is held before the state moves: a persistence failure leaves
      // the record pending-with-result, which a retry reads instead of
      // launching a second child, while the durable row stays pending for the
      // restart's own reconciliation.
      record.result = result;
      const state = result.outcome === "failed" ? "failed" : "settled";
      await this.#options.settleInvocation?.({ ...record, state });
      record.state = state;
    }
    return record.result ?? result;
  }
}

/**
 * A digest of what a request asks for.
 *
 * The identity of a request is its id plus its payload: `docs/run-lifecycle.md`
 * §Control actions, "A repeated request ID with the same payload returns the
 * recorded outcome; reuse with a different payload fails." The fields are listed
 * explicitly rather than serialising the whole object, so a field added later
 * does not silently change the identity of requests already recorded.
 */
export function payloadHashOf(request: InvocationRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        request.task,
        request.modelProfileRef,
        request.requestedScopeRef,
        request.selectedMaterialRefs,
        request.reuseAssessmentRef ?? null,
        request.requiredCapabilities ?? [],
        // The native tool call the invocation answers is part of what the
        // request asks for: `docs/rlm-runtime.md` §Invocation Interface, "The
        // host settles each result slot once and returns it as the parent Pi
        // tool result." Adopting a record recorded for a different call would
        // pair a persisted result with the wrong native call.
        request.parentToolCallId,
      ]),
    )
    .digest("hex");
}
