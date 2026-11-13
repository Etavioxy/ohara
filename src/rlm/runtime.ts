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
  parentChain?: string[];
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
  /** Intersects the caller's authority with the requested scope; throws when it would widen. */
  intersectScope(callerScopeRef: string, requestedScopeRef: string): string;
  launchChild(request: InvocationRequest & { depth: number; scopeRef: string }): Promise<ChildLaunch>;
}

export type InvocationState = "pending" | "settled" | "cancelled" | "retained" | "failed";

export interface InvocationRecord {
  invocationId: string;
  requestId: string;
  callerExecutionId: string;
  childExecutionId?: string;
  depth: number;
  state: InvocationState;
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

  /** Starts an invocation without waiting for its child. */
  begin(request: InvocationRequest): InvocationRecord {
    const existingId = this.#invocationIdByRequest.get(request.requestId);
    if (existingId !== undefined) {
      return this.#invocations.get(existingId)!;
    }

    const record: InvocationRecord = {
      invocationId: randomUUID(),
      requestId: request.requestId,
      callerExecutionId: request.callerExecutionId,
      depth: this.#limits.depthOf(request.parentChain ?? []),
      state: "pending",
    };
    this.#invocations.set(record.invocationId, record);
    this.#invocationIdByRequest.set(request.requestId, record.invocationId);
    return record;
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
      const required = request.requiredCapabilities ?? [];
      const missing = required.filter((capability) => !profile.capabilities.includes(capability));
      if (missing.length > 0) {
        throw new RlmError("missing_capability", `the profile lacks ${missing.join(", ")}`);
      }
      scopeRef = this.#options.intersectScope(request.callerExecutionId, request.requestedScopeRef);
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

  status(invocationId: string, callerExecutionId?: string): InvocationRecord {
    const record = this.#invocations.get(invocationId);
    if (record === undefined) {
      throw new RlmError("unknown_invocation", `unknown invocation: ${invocationId}`);
    }
    if (callerExecutionId !== undefined && record.callerExecutionId !== callerExecutionId) {
      throw new RlmError("not_owned", "an invocation is addressable only by its caller");
    }
    return record;
  }

  cancel(invocationId: string): InvocationRecord {
    const record = this.status(invocationId);
    if (DECIDED.has(record.state)) return record;
    record.state = "cancelled";
    record.result = {
      invocationId,
      outcome: "cancelled",
      probeRecordRefs: [],
      unresolved: [],
    };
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
  settle(invocationId: string, result: Partial<InvocationResult>): InvocationRecord {
    const record = this.status(invocationId);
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
  finishWithoutResult(invocationId: string): InvocationRecord {
    const record = this.status(invocationId);
    if (DECIDED.has(record.state)) return record;
    this.#decide(record, {
      invocationId,
      outcome: "failed",
      probeRecordRefs: [],
      unresolved: [],
      error: { code: "missing_result", message: "the turn ended without a valid result" },
    });
    return record;
  }

  #decide(record: InvocationRecord, result: InvocationResult): InvocationResult {
    if (!DECIDED.has(record.state)) {
      record.state = result.outcome === "failed" ? "failed" : "settled";
      record.result = result;
    }
    return record.result ?? result;
  }
}
