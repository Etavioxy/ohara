/**
 * Manages recursive invocations.
 *
 * One invocation owns one child session and one result slot. The result slot
 * settles once and returns as the parent tool result. A completed invocation is
 * not proof that its caller's goal is complete.
 *
 * After a host restart the old tool callback no longer exists; a persisted
 * result is delivered to the reconstructed caller as ordinary follow-up input,
 * never as an unpaired native tool result.
 */

import { randomUUID } from "node:crypto";
import { LimitError, RecursionLimits, type RecursionLimitConfig } from "./limits.js";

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
  intersectScope(callerScopeRef: string, requestedScopeRef: string): unknown;
  launchChild(request: InvocationRequest & { depth: number }): Promise<ChildLaunch>;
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
  error?: { code: string; message: string };
}

export class RlmError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RlmError";
    this.code = code;
  }
}

export class RlmRuntime {
  readonly #options: RlmRuntimeOptions;
  readonly #limits: RecursionLimits;
  readonly #invocations = new Map<string, InvocationRecord>();
  readonly #byRequest = new Map<string, string>();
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
    const existingId = this.#byRequest.get(request.requestId);
    if (existingId !== undefined) {
      return this.#invocations.get(existingId)!;
    }

    const depth = this.#limits.depthOf(request.parentChain ?? []);
    const record: InvocationRecord = {
      invocationId: randomUUID(),
      requestId: request.requestId,
      callerExecutionId: request.callerExecutionId,
      depth,
      state: "pending",
    };
    this.#invocations.set(record.invocationId, record);
    this.#byRequest.set(request.requestId, record.invocationId);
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
    if (record.state === "settled" && record.result !== undefined) {
      return record.result;
    }

    const depth = record.depth;
    let reservation;
    try {
      reservation = this.#limits.reserve({ depth });
    } catch (error) {
      if (error instanceof LimitError) {
        const result: InvocationResult = {
          invocationId: record.invocationId,
          outcome: "limited",
          probeRecordRefs: [],
          unresolved: error.unresolved,
        };
        record.state = "settled";
        record.result = result;
        return result;
      }
      throw error;
    }

    const profile = this.#options.resolveProfile(request.modelProfileRef);
    const required = request.requiredCapabilities ?? [];
    const missing = required.filter((capability) => !profile.capabilities.includes(capability));
    if (missing.length > 0) {
      this.#limits.cancelReservation(reservation);
      const result: InvocationResult = {
        invocationId: record.invocationId,
        outcome: "failed",
        probeRecordRefs: [],
        unresolved: [],
        error: { code: "missing_capability", message: `the profile lacks ${missing.join(", ")}` },
      };
      record.state = "failed";
      record.result = result;
      record.error = result.error;
      return result;
    }

    try {
      this.#options.intersectScope(request.callerExecutionId, request.requestedScopeRef);
    } catch (error) {
      this.#limits.cancelReservation(reservation);
      const result: InvocationResult = {
        invocationId: record.invocationId,
        outcome: "failed",
        probeRecordRefs: [],
        unresolved: [],
        error: { code: (error as RlmError).code ?? "scope_rejected", message: (error as Error).message },
      };
      record.state = "failed";
      record.result = result;
      record.error = result.error;
      return result;
    }

    this.#limits.launch();
    try {
      const child = await this.#options.launchChild({ ...request, depth });
      record.childExecutionId = child.childExecutionId;
      const result: InvocationResult = {
        invocationId: record.invocationId,
        outcome: "completed",
        ...(child.reportRef === undefined ? {} : { reportRef: child.reportRef }),
        probeRecordRefs: child.probeRecordRefs,
        unresolved: child.unresolved,
      };
      record.state = "settled";
      record.result = result;
      return result;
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
    if (record.state === "pending") record.state = "cancelled";
    return record;
  }

  /** Marks a caller generation as superseded; late results are retained, not settled. */
  supersedeCaller(callerExecutionId: string): void {
    this.#supersededCallers.add(callerExecutionId);
  }

  /** Settles a result slot once. */
  settle(invocationId: string, result: Partial<InvocationResult>): InvocationRecord {
    const record = this.status(invocationId);
    if (record.state === "settled" || record.state === "retained") {
      return record;
    }
    if (this.#supersededCallers.has(record.callerExecutionId)) {
      record.state = "retained";
      return record;
    }
    record.state = "settled";
    record.result = {
      invocationId,
      outcome: result.outcome ?? "completed",
      probeRecordRefs: result.probeRecordRefs ?? [],
      unresolved: result.unresolved ?? [],
      ...(result.reportRef === undefined ? {} : { reportRef: result.reportRef }),
      ...(result.error === undefined ? {} : { error: result.error }),
    };
    return record;
  }

  /** A turn that ends without a valid result records `failed` with `missing_result`. */
  finishWithoutResult(invocationId: string): InvocationRecord {
    const record = this.status(invocationId);
    if (record.state === "settled") return record;
    record.state = "failed";
    record.error = { code: "missing_result", message: "the turn ended without a valid result" };
    record.result = {
      invocationId,
      outcome: "failed",
      probeRecordRefs: [],
      unresolved: [],
      error: record.error,
    };
    return record;
  }
}
