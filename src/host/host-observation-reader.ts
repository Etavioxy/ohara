/**
 * The observation reader an ordinary host serves.
 *
 * The wiring lives here rather than at the call site so a test can run the same
 * composition the host runs. A test that re-declared these lambdas would assert
 * a copy of the wiring, and the copy would keep passing after the real one was
 * changed — which is exactly the defect this module exists to make visible.
 *
 * Two authorizations are involved and they are not the same check:
 *
 * - The run is the unit of observation. The endpoint has already decided that
 *   the principal may observe the run, so the reader's execution filter is
 *   existence: every execution in an observable run is observable.
 * - A record names the policy it was published under, and that policy grants
 *   access to the execution the record belongs to. The resource is therefore
 *   recovered from the policy, not assumed to be the run: a grant on one
 *   execution does not authorize another's records.
 */

import type { ExecutionStore } from "../storage/execution-store.js";
import type { PolicyStore } from "../storage/policies.js";
import { RunObservationReader } from "./run-observation-reader.js";
import { executionOfPolicy } from "./execution-policy.js";

export interface HostObservationReaderOptions {
  store: ExecutionStore;
  policies: PolicyStore;
  /** The native entries the owning session currently holds, by session id. */
  activeEntryIdsOf(sessionId: string): readonly string[] | undefined;
  /**
   * Reports whether a checkpoint can actually be resumed.
   *
   * Readable is not resumable: a checkpoint whose references no longer resolve
   * is still a readable record while `resume` refuses it. The service that owns
   * the rule answers this, so a resume control is not offered for a checkpoint
   * that would then be refused.
   */
  isResumable?(checkpointId: string): boolean;
}

/** Builds the reader an ordinary host serves its observation socket with. */
export function buildHostObservationReader(options: HostObservationReaderOptions): RunObservationReader {
  const { store, policies, activeEntryIdsOf, isResumable } = options;
  return new RunObservationReader({
    store,
    authorizeExecution: (_principal, id) => store.readExecution(id) !== undefined,
    authorizeRecord: (principal, policy) => {
      const owner = executionOfPolicy(policy);
      return owner !== undefined && policies.authorizes(policy, principal, owner, "read");
    },
    activeEntryIdsOf,
    ...(isResumable === undefined ? {} : { isResumable }),
  });
}
