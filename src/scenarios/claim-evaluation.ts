/**
 * Evaluates a scenario claim against the facts the kernel actually records.
 *
 * A claim is coverage only if something checks it. This module is that check:
 * it reads the recorded execution and invocation facts and compares them with
 * what the claim asserts. A claim whose fact nothing records is not evaluated
 * here — the pack reports it as unsupported instead, so it cannot pass by
 * being skipped.
 */

import type { ScenarioAssertion, ScenarioClaim } from "./feature-packs.js";

/** The facts a claim can be checked against. */
export interface ClaimFacts {
  /** The execution an actor was bound to, if it was launched. */
  executionOf(actor: string): { state: string; parentId?: string } | undefined;
  /** The invocation a child actor ran under, if it ran under one. */
  invocationOf(actor: string): { parentActor?: string; outcome?: string; attempts?: number } | undefined;
}

export type ClaimVerdict =
  | { status: "holds" }
  | { status: "fails"; detail: string }
  /** The fact the claim names is not recorded by this build. */
  | { status: "unsupported"; needs: string };

/**
 * The facts this build records.
 *
 * `state` and `parent` are recorded by the kernel; `direction`,
 * `source_unchanged` and `return_slot` are not, so a claim naming them is
 * unsupported rather than passing.
 */
const OBSERVABLE_EXECUTION_FACTS: ReadonlySet<string> = new Set(["state"]);
const OBSERVABLE_INVOCATION_FACTS: ReadonlySet<string> = new Set(["parent", "outcome", "attempts"]);

export function evaluateClaim(claim: ScenarioClaim, facts: ClaimFacts): ClaimVerdict {
  const assertion = claim.assertion;
  switch (assertion.kind) {
    case "execution":
      return evaluateExecution(assertion, facts);
    case "invocation":
      return evaluateInvocation(assertion, facts);
    default:
      // Every other kind needs a module this build does not have; the pack
      // names the contract it needs.
      return { status: "unsupported", needs: claim.contract };
  }
}

function evaluateExecution(
  assertion: Extract<ScenarioAssertion, { kind: "execution" }>,
  facts: ClaimFacts,
): ClaimVerdict {
  if (!OBSERVABLE_EXECUTION_FACTS.has(assertion.fact)) {
    return { status: "unsupported", needs: `execution.${assertion.fact}` };
  }
  const execution = facts.executionOf(assertion.actor);
  if (execution === undefined) {
    return { status: "fails", detail: `${assertion.actor} was never launched` };
  }
  if (execution.state !== assertion.equals) {
    return { status: "fails", detail: `${assertion.actor} is ${execution.state}, not ${String(assertion.equals)}` };
  }
  return { status: "holds" };
}

function evaluateInvocation(
  assertion: Extract<ScenarioAssertion, { kind: "invocation" }>,
  facts: ClaimFacts,
): ClaimVerdict {
  if (!OBSERVABLE_INVOCATION_FACTS.has(assertion.fact)) {
    return { status: "unsupported", needs: `invocation.${assertion.fact}` };
  }
  const invocation = facts.invocationOf(assertion.actor);
  if (invocation === undefined) {
    return { status: "fails", detail: `${assertion.actor} ran under no invocation` };
  }
  const actual = assertion.fact === "parent"
    ? invocation.parentActor
    : assertion.fact === "outcome"
      ? invocation.outcome
      : invocation.attempts;
  if (actual !== assertion.equals) {
    return { status: "fails", detail: `${assertion.actor} ${assertion.fact} is ${String(actual)}, not ${String(assertion.equals)}` };
  }
  return { status: "holds" };
}
