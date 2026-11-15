import { describe, expect, it } from "vitest";
import { evaluateClaim, type ClaimFacts } from "../../../src/scenarios/claim-evaluation.js";
import { loadScenarioPack } from "../../../src/scenarios/feature-packs.js";

/**
 * `docs/testing/agent-scenario-generator.md` §Developer surface and trace:
 * "unevaluated checks are unknown, and unavailable observation capabilities are
 * unsupported."
 *
 * A claim whose act has not been launched yet has not been checked. Reporting it
 * as failing says the design is broken when the program has simply not reached
 * the step that would establish it — which is what a run stopped at its first
 * barrier would report for every later claim.
 */
const NOTHING_RUN: ClaimFacts = {
  executionOf: () => undefined,
  invocationOf: () => undefined,
  reached: () => false,
};

const RAN: ClaimFacts = {
  executionOf: (actor) => (actor === "main" ? { state: "running" } : undefined),
  invocationOf: () => ({ parentActor: "main", outcome: "completed" }),
  reached: () => true,
};

describe("a claim the program has not reached", () => {
  it("is unknown rather than failing before its actor runs", () => {
    const pack = loadScenarioPack("recursive-work", { seed: "fixed" });
    const claim = pack.claims.find((candidate) => candidate.feature === "nested-invocation");
    expect(claim).toBeDefined();

    expect(evaluateClaim(claim!, NOTHING_RUN).status).toBe("unknown");
  });

  it("is still failing once the step was reached and the fact does not hold", () => {
    // Unknown and failing are different answers: a reached claim that does not
    // hold is a defect in the design, not an unevaluated one.
    const pack = loadScenarioPack("recursive-work", { seed: "fixed" });
    const claim = pack.claims.find((candidate) => candidate.feature === "nested-invocation");
    const verdict = evaluateClaim(claim!, {
      executionOf: RAN.executionOf,
      invocationOf: (actor) => (actor === "verification" ? { parentActor: "someone-else" } : undefined),
      reached: () => true,
    });

    expect(verdict.status).toBe("fails");
  });

  it("separates unknown from unsupported", () => {
    // Unsupported is about this build: nothing records the fact, so no later
    // position can establish it. Unknown is about this run: the fact is
    // recordable and the program has not reached it.
    const pack = loadScenarioPack("recursive-work", { seed: "fixed" });
    const unsupported = pack.claims.find((candidate) => candidate.feature === "inspect-waiting-parent");
    expect(unsupported).toBeDefined();

    expect(evaluateClaim(unsupported!, RAN).status).toBe("unsupported");
  });

  it("reports an execution claim as unknown until its program position passes", () => {
    const pack = loadScenarioPack("daily-and-fork", { seed: "fixed" });
    // The fork's state is the one that depends on the program getting there: the
    // main execution is running from the start, so it can never be unknown.
    const claim = pack.claims.find((candidate) => candidate.feature === "conversation-waits");
    expect(claim).toBeDefined();

    expect(evaluateClaim(claim!, NOTHING_RUN).status).toBe("unknown");
    expect(evaluateClaim(claim!, RAN).status).toBe("fails");
  });
});
