/**
 * Evaluates a scenario claim against the facts the kernel actually records.
 *
 * A claim is coverage only if something checks it. This module is that check:
 * it reads the recorded execution and invocation facts and compares them with
 * what the claim asserts. A claim whose fact nothing records is not evaluated
 * here — the pack reports it as unsupported instead, so it cannot pass by
 * being skipped.
 *
 * The set of observable facts is stated once, here, and read by both callers:
 * the pack asks it at load time to report what it cannot establish, and the
 * evaluator asks it at describe time to decide what it can compare. A second list
 * would let the two answers disagree about one claim.
 */

import type { ScenarioAssertion, ScenarioClaim } from "./feature-packs.js";

/** The facts a claim can be checked against. */
export interface ClaimFacts {
  /** The execution an actor was bound to, if it was launched. */
  executionOf(actor: string): { state: string; parentId?: string } | undefined;
  /** The invocation a child actor ran under, if it ran under one. */
  invocationOf(actor: string): { parentActor?: string; outcome?: string } | undefined;
  /**
   * Whether the program has passed the step this claim names.
   *
   * The distinction decides between two answers that look alike: a claim whose
   * actor has not been launched yet is unevaluated, while one whose actor should
   * have been launched and was not is a defect. Without this, a run stopped at
   * its first barrier reports every later claim as failing.
   */
  reached(claim: ScenarioClaim): boolean;
}

export type ClaimVerdict =
  | { status: "holds" }
  | { status: "fails"; detail: string }
  /** The fact is recordable, and the program has not reached this claim yet. */
  | { status: "unknown" }
  /** The fact the claim names is not recorded by this build. */
  | { status: "unsupported"; needs: string };

/**
 * The facts this build records, by assertion kind.
 *
 * `state` and `parent` are recorded by the kernel; `direction`,
 * `source_unchanged`, `return_slot`, `usage_known` and `attempts` are not, so a
 * claim naming them is unsupported rather than passing. A kind that is absent
 * from the table is not observable at all — every fact it names needs a module
 * this build does not have.
 */
const OBSERVABLE_FACTS: Readonly<Record<string, ReadonlySet<string>>> = {
  execution: new Set(["state"]),
  invocation: new Set(["parent", "outcome"]),
};

/** The facts of one assertion kind that this build records. */
export function observableFactsOf(kind: string): ReadonlySet<string> {
  return OBSERVABLE_FACTS[kind] ?? new Set<string>();
}

/**
 * Whether this build records the fact an assertion names.
 *
 * Reads the kind's set rather than the kind alone: `execution` is partly
 * observable, so a claim about `direction` under it is still unsupported.
 */
export function isObservable(assertion: ScenarioAssertion): boolean {
  const facts = OBSERVABLE_FACTS[assertion.kind];
  if (facts === undefined) return false;
  const fact = "fact" in assertion ? assertion.fact : undefined;
  return fact === undefined || facts.has(fact);
}

export function evaluateClaim(claim: ScenarioClaim, facts: ClaimFacts): ClaimVerdict {
  const assertion = claim.assertion;
  switch (assertion.kind) {
    case "execution":
      return evaluateExecution(claim, assertion, facts);
    case "invocation":
      return evaluateInvocation(claim, assertion, facts);
    default:
      // Every other kind needs a module this build does not have; the pack
      // names the contract it needs.
      return { status: "unsupported", needs: claim.contract };
  }
}

function evaluateExecution(
  claim: ScenarioClaim,
  assertion: Extract<ScenarioAssertion, { kind: "execution" }>,
  facts: ClaimFacts,
): ClaimVerdict {
  if (!observableFactsOf(assertion.kind).has(assertion.fact)) {
    return { status: "unsupported", needs: `execution.${assertion.fact}` };
  }
  const execution = facts.executionOf(assertion.actor);
  // An actor the program has not launched yet is unevaluated, not absent. The
  // two cases read the same from this function, so the caller's position is what
  // tells them apart.
  if (execution === undefined) {
    return facts.reached(claim)
      ? { status: "fails", detail: `${assertion.actor} was never launched` }
      : { status: "unknown" };
  }
  if (execution.state !== assertion.equals) {
    return { status: "fails", detail: `${assertion.actor} is ${execution.state}, not ${String(assertion.equals)}` };
  }
  return { status: "holds" };
}

function evaluateInvocation(
  claim: ScenarioClaim,
  assertion: Extract<ScenarioAssertion, { kind: "invocation" }>,
  facts: ClaimFacts,
): ClaimVerdict {
  if (!observableFactsOf(assertion.kind).has(assertion.fact)) {
    return { status: "unsupported", needs: `invocation.${assertion.fact}` };
  }
  const invocation = facts.invocationOf(assertion.actor);
  if (invocation === undefined) {
    return facts.reached(claim)
      ? { status: "fails", detail: `${assertion.actor} ran under no invocation` }
      : { status: "unknown" };
  }
  // Only the facts above reach here, so the comparison is exhaustive over them:
  // a fact the table does not record was answered unsupported before this point.
  const actual = assertion.fact === "parent" ? invocation.parentActor : invocation.outcome;
  if (actual !== assertion.equals) {
    return { status: "fails", detail: `${assertion.actor} ${assertion.fact} is ${String(actual)}, not ${String(assertion.equals)}` };
  }
  return { status: "holds" };
}
