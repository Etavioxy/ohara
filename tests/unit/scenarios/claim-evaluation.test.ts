import { describe, expect, it } from "vitest";
import { evaluateClaim, type ClaimFacts } from "../../../src/scenarios/claim-evaluation.js";
import type { ScenarioClaim } from "../../../src/scenarios/feature-packs.js";

function facts(overrides: Partial<ClaimFacts> = {}): ClaimFacts {
  return {
    executionOf: (actor) => (actor === "main" ? { state: "running" } : undefined),
    invocationOf: (actor) => (actor === "child" ? { parentActor: "main", outcome: "completed", attempts: 1 } : undefined),
    // These checks are about a program that has reached every claim, so an
    // absent fact is a defect here rather than an earlier position.
    reached: () => true,
    ...overrides,
  };
}

function claim(assertion: ScenarioClaim["assertion"]): ScenarioClaim {
  return { feature: "f", contract: "docs/run-lifecycle.md#states", action: { kind: "step", position: 0 }, assertion };
}

describe("claim evaluation", () => {
  it("holds when the recorded state matches", () => {
    const verdict = evaluateClaim(
      claim({ kind: "execution", actor: "main", fact: "state", equals: "running" }),
      facts(),
    );

    expect(verdict).toEqual({ status: "holds" });
  });

  it("fails when the recorded state differs", () => {
    const verdict = evaluateClaim(
      claim({ kind: "execution", actor: "main", fact: "state", equals: "waiting" }),
      facts(),
    );

    expect(verdict).toMatchObject({ status: "fails" });
  });

  it("fails when the actor was never launched", () => {
    // A claim about an execution that does not exist is not a pass.
    const verdict = evaluateClaim(
      claim({ kind: "execution", actor: "absent", fact: "state", equals: "running" }),
      facts(),
    );

    expect(verdict).toMatchObject({ status: "fails" });
  });

  it("reports an execution fact this build does not record as unsupported", () => {
    // `direction` is asserted by the daily pack but no module records it, so
    // the claim cannot pass by being skipped.
    const verdict = evaluateClaim(
      claim({ kind: "execution", actor: "conversation", fact: "direction", equals: "release_task" }),
      facts(),
    );

    expect(verdict).toMatchObject({ status: "unsupported" });
  });

  it("holds when the recorded invocation parent matches", () => {
    const verdict = evaluateClaim(
      claim({ kind: "invocation", actor: "child", fact: "parent", equals: "main" }),
      facts(),
    );

    expect(verdict).toEqual({ status: "holds" });
  });

  it("holds when the recorded outcome matches", () => {
    const verdict = evaluateClaim(
      claim({ kind: "invocation", actor: "child", fact: "outcome", equals: "completed" }),
      facts(),
    );

    expect(verdict).toEqual({ status: "holds" });
  });

  it("fails when the invocation outcome differs", () => {
    const verdict = evaluateClaim(
      claim({ kind: "invocation", actor: "child", fact: "outcome", equals: "failed" }),
      facts(),
    );

    expect(verdict).toMatchObject({ status: "fails" });
  });

  it("reports a probe claim as unsupported with its contract", () => {
    const verdict = evaluateClaim(
      claim({ kind: "probe", fixture: "prior-finding", fact: "adoptions", equals: 1 }),
      facts(),
    );

    expect(verdict).toEqual({ status: "unsupported", needs: "docs/run-lifecycle.md#states" });
  });
});
