/**
 * Builds the recursive runtime over the host's own surfaces.
 *
 * The runtime does not resolve authority, depth or child launches itself: each is
 * a host question. A caller's scope comes from its execution identity, its depth
 * from the persisted parent chain, and a child from a real session. This module
 * is where those answers are bound to the runtime, so the runtime never reads
 * them from a request.
 */

import { RlmRuntime, type ChildLaunch, type InvocationRecord, type RlmRuntimeOptions } from "./runtime.js";
import type { RecursionLimitConfig } from "./limits.js";
import type { ResolvedProfile } from "./runtime.js";

export interface RlmServicesOptions {
  limits: RecursionLimitConfig;
  resolveProfile(profileRef: string): ResolvedProfile;
  /** Resolves the caller's own scope reference from its execution identity. */
  callerScopeOf(callerExecutionId: string): string | undefined;
  /** Intersects the caller's authority with the requested scope. */
  intersectScope(callerScopeRef: string, requestedScopeRef: string): string;
  /** The persisted ancestor chain of an execution. */
  parentChainOf(callerExecutionId: string): string[];
  /** Launches a child session and waits for its result. */
  launchChild(request: Parameters<RlmRuntimeOptions["launchChild"]>[0]): Promise<ChildLaunch>;
  /** Persists an invocation record so a restart can reconcile it. */
  recordInvocation?(record: InvocationRecord): void;
  /**
   * Persists a settled state after its result payload is durable, so a row that
   * says settled carries a reference that resolves.
   */
  settleInvocation?(record: InvocationRecord): Promise<void>;
  /** Reads a persisted invocation by its request identity, so a restart adopts it. */
  findInvocation?(requestId: string): InvocationRecord | undefined;
  /** Resolves the reuse assessment a caller recorded before expanding an inquiry. */
  reuseAssessmentOf?(reference: string):
    | { outcome: "reuse" | "supplement" | "investigate_new"; supportedFindings: string[] }
    | undefined;
}

export function buildRlmRuntime(options: RlmServicesOptions): RlmRuntime {
  return new RlmRuntime({
    limits: options.limits,
    resolveProfile: options.resolveProfile,
    callerScopeOf: options.callerScopeOf,
    intersectScope: options.intersectScope,
    parentChainOf: options.parentChainOf,
    launchChild: options.launchChild,
    ...(options.recordInvocation === undefined ? {} : { recordInvocation: options.recordInvocation }),
    ...(options.settleInvocation === undefined ? {} : { settleInvocation: options.settleInvocation }),
    ...(options.findInvocation === undefined ? {} : { findInvocation: options.findInvocation }),
    ...(options.reuseAssessmentOf === undefined ? {} : { reuseAssessmentOf: options.reuseAssessmentOf }),
  });
}
