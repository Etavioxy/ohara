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
import type { ExecutionStore } from "../storage/execution-store.js";
import { parseReference } from "../storage/reference.js";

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

/**
 * The run an execution belongs to.
 *
 * Events are published under the run, so a connection attached to a child has to
 * be matched against the run that child belongs to. An unknown execution answers
 * with itself: the attachment is refused elsewhere, and inventing a run here
 * would let an unknown identity observe one.
 *
 * Both composition roots need this answer, so it is stated once rather than
 * written twice with the same fallback and only one explanation.
 */
export function rootRunOf(store: ExecutionStore, executionId: string): string {
  return store.readExecution(executionId)?.rootRunId ?? executionId;
}

/**
 * Whether a principal may read the material a reference names.
 *
 * Used where a message's provenance is checked against its recipient's access.
 * Three answers, and the difference matters:
 *
 * - `true`  — the record exists and the principal's policy grants `read`;
 * - `false` — the record exists and the grant is absent;
 * - `undefined` — the reference names no record the host holds, which a caller
 *   must treat as unknown provenance rather than as public.
 *
 * The policy is the record's own, evaluated for the given principal: authorizing
 * by the record's existence alone would let any reader see any published
 * material by naming it. The resource a grant names is the execution the policy
 * governs, not the record's own identity — the same evaluation the observation
 * reader performs, so a record readable there is readable here.
 */
export function authorizesReference(
  store: ExecutionStore,
  policies: PolicyStore,
  principalId: string,
  reference: string,
): boolean | undefined {
  let parsed;
  try {
    parsed = parseReference(reference);
  } catch {
    // A reference that does not parse names nothing, which is unknown rather
    // than readable.
    return undefined;
  }
  const rows = store.query<{ policy_ref: string }>(
    `select policy_ref from records where id = ? and revision = ?`,
    parsed.id,
    parsed.revision,
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  return authorizesPolicy(policies, principalId, row.policy_ref);
}

/**
 * Whether a principal may read a record published under `policyRef`.
 *
 * The resource a grant names is the execution the policy governs, not the
 * record's own identity: the same evaluation the observation reader performs, so
 * a record readable there is readable here. Stated once because the record
 * reader and the reference reader must not answer differently.
 */
export function authorizesPolicy(
  policies: PolicyStore,
  principalId: string,
  policyRef: string,
): boolean {
  const owner = executionOfPolicy(policyRef);
  if (owner === undefined) return false;
  return policies.authorizes(policyRef, principalId, owner, "read");
}
