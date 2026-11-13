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

import { randomUUID } from "node:crypto";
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
}

export interface InvocationResult {
  invocationId: string;
  outcome: "completed" | "limited" | "cancelled" | "failed";
  reportRef?: string;
  probeRecordRefs: string[];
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
  launchChild(request: InvocationRequest & { depth: number; scopeRef: string }): Promise<ChildLaunch>;
  /** Persists an invocation record so a restart can reconcile it. */
  recordInvocation?(record: InvocationRecord): void;
}

export type InvocationState = "pending" | "settled" | "cancelled" | "retained" | "failed";

export interface InvocationRecord {
  invocationId: string;
  requestId: string;
  callerExecutionId: string;
  childExecutionId?: string;
  depth: number;
  state: InvocationState;
  /** The resolved provider, model and settings the call ran under. */
  profile?: ResolvedProfile;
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

export class RlmRuntime {
  readonly #options: RlmRuntimeOptions;
  readonly #limits: RecursionLimits;
  readonly #invocations = new Map<string, InvocationRecord>();
  readonly #invocationIdByRequest = new Map<string, string>();
  readonly #supersededCallers = new Set<string>();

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
   * caller asks again. Keying on the request ID alone would let one caller read
   * another's invocation and its result by reusing the ID.
   */
  begin(request: InvocationRequest): InvocationRecord {
    const existingId = this.#invocationIdByRequest.get(request.requestId);
    if (existingId !== undefined) {
      const existing = this.#invocations.get(existingId);
      if (existing !== undefined && existing.callerExecutionId === request.callerExecutionId) {
        return existing;
      }
      throw new RlmError(
        "request_id_conflict",
        `request ${request.requestId} belongs to another caller`,
      );
    }

    const record: InvocationRecord = {
      invocationId: randomUUID(),
      requestId: request.requestId,
      callerExecutionId: request.callerExecutionId,
      depth: this.#limits.depthOf(this.#options.parentChainOf(request.callerExecutionId)),
      state: "pending",
    };
    this.#invocations.set(record.invocationId, record);
    this.#invocationIdByRequest.set(request.requestId, record.invocationId);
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

    // The child runs under its own permit; the caller keeps its own while it
    // awaits the child's result. Releasing the caller's permit here would make
    // the concurrency limit unreachable, because every launch would immediately
    // refund the permit it just took. The permit is released only when the child
    // itself waits for its own descendants, which is the child's own decision.
    try {
      const child = await this.#options.launchChild({ ...request, depth: record.depth, scopeRef });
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
      this.#limits.complete();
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
  cancel(invocationId: string, callerExecutionId: string): InvocationRecord {
    const record = this.status(invocationId, callerExecutionId);
    const cancelled = this.#cancelOne(record);
    this.#cancelDescendantsOf(record);
    return cancelled;
  }

  /**
   * Cancels every invocation reachable from `record` through the caller chain.
   *
   * The chain is walked to its end rather than one level: a grandchild whose
   * caller is the child is still owned by the cancelled invocation, and leaving
   * it running would let a cancelled subtree keep producing effects.
   */
  #cancelDescendantsOf(record: InvocationRecord): void {
    const owned = [...this.#invocations.values()].filter(
      (candidate) => candidate.callerExecutionId === record.childExecutionId,
    );
    for (const candidate of owned) {
      this.#cancelOne(candidate);
      this.#cancelDescendantsOf(candidate);
    }
  }

  #cancelOne(record: InvocationRecord): InvocationRecord {
    if (DECIDED.has(record.state)) return record;
    record.state = "cancelled";
    record.result = {
      invocationId: record.invocationId,
      outcome: "cancelled",
      probeRecordRefs: [],
      unresolved: [],
    };
    this.#options.recordInvocation?.(record);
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
  settle(invocationId: string, callerExecutionId: string, result: Partial<InvocationResult>): InvocationRecord {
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
      record.state = "retained";
      record.result = settled;
      return record;
    }

    record.state = "settled";
    record.result = settled;
    return record;
  }

  /** A turn that ends without a valid result records `failed` with `missing_result`. */
  finishWithoutResult(
    invocationId: string,
    callerExecutionId: string,
    partial?: { reportRef?: string; unresolved?: string[] },
  ): InvocationRecord {
    const record = this.status(invocationId, callerExecutionId);
    if (DECIDED.has(record.state)) return record;
    this.#decide(record, {
      invocationId,
      outcome: "failed",
      probeRecordRefs: [],
      unresolved: partial?.unresolved ?? [],
      ...(partial?.reportRef === undefined ? {} : { reportRef: partial.reportRef }),
      error: { code: "missing_result", message: "the turn ended without a valid result" },
    });
    return record;
  }

  #decide(record: InvocationRecord, result: InvocationResult): InvocationResult {
    if (!DECIDED.has(record.state)) {
      record.state = result.outcome === "failed" ? "failed" : "settled";
      record.result = result;
      this.#options.recordInvocation?.(record);
    }
    return record.result ?? result;
  }
}
