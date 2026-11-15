/**
 * The policy that governs one execution's records.
 *
 * A record names the policy it was published under, and a reader authorizes by
 * resolving that policy against the execution the record belongs to. Two things
 * therefore have to agree: the host publishes a policy for each execution, and
 * the reader can recover the execution from the policy's identity.
 *
 * A policy that is never published resolves to nothing, so every read under it
 * is denied — and a denied read is indistinguishable from a record that does not
 * exist. That is why publication is part of this module rather than a step a
 * caller is expected to remember.
 */

import type { PolicyStore } from "../storage/policies.js";

const PREFIX = "ohara://policy/execution/";

/** The policy reference that governs one execution's records. */
export function executionPolicyRef(executionId: string): string {
  return `${PREFIX}${executionId}`;
}

/** The execution a policy governs, read back from the policy's own identity. */
export function executionOfPolicy(policyRef: string): string | undefined {
  return policyRef.startsWith(PREFIX) ? policyRef.slice(PREFIX.length) : undefined;
}

/**
 * Publishes the execution's policy if it is not published yet, and returns it.
 *
 * The grant is the host user's own: this host authorizes by run, and the host
 * user owns every execution in it. A narrower grant would need a per-execution
 * principal that this host does not yet keep.
 */
export function ensureExecutionPolicy(policies: PolicyStore, executionId: string): string {
  const policyRef = executionPolicyRef(executionId);
  if (policies.current(policyRef) === undefined) {
    policies.publish({
      id: policyRef,
      inheritedRefs: [],
      grants: [{ principalId: "host-user", resourceId: executionId, actions: ["read", "write", "control"] }],
    });
  }
  return policyRef;
}
