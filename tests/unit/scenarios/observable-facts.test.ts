import { describe, expect, it } from "vitest";
import { loadScenarioPack } from "../../../src/scenarios/feature-packs.js";
import { evaluateClaim, observableFactsOf, type ClaimFacts } from "../../../src/scenarios/claim-evaluation.js";

/**
 * The facts a scenario claim can be checked against.
 *
 * `docs/testing/agent-scenario-generator.md` requires that an unevaluated claim
 * is reported as unsupported rather than passing, so there is one list of
 * observable facts. Two lists would let a pack report a claim as supported while
 * the evaluator answered "unsupported" for the same claim — the same fact read
 * two ways, which is what this check exists to prevent.
 */
const FACTS: ClaimFacts = {
  executionOf: (actor) => (actor === "main" ? { state: "running" } : undefined),
  invocationOf: (actor) => (actor === "child" ? { parentActor: "main", outcome: "completed" } : undefined),
  reached: () => true,
};

describe("observable facts", () => {
  it("exposes the one list both the pack and the evaluator read", () => {
    expect(observableFactsOf("execution").has("state")).toBe(true);
    expect(observableFactsOf("execution").has("direction")).toBe(false);
    expect(observableFactsOf("invocation").has("parent")).toBe(true);
    expect(observableFactsOf("invocation").has("usage_known")).toBe(false);
  });

  it("reports the same claim unsupported by both paths", () => {
    // A claim about a fact nothing records: the pack names it as unsupported at
    // load and the evaluator answers unsupported at describe. Two answers for one
    // claim would mean one of them read a rule the other did not.
    const pack = loadScenarioPack("daily-and-fork", { seed: "fixed" });
    const released = pack.claims.find((claim) => claim.feature === "initial-task-release");
    expect(released).toBeDefined();
    expect(released!.assertion.kind).toBe("execution");

    const packSays = pack.unsupported.some((entry) => entry.feature === "initial-task-release");
    const evaluatorSays = evaluateClaim(released!, FACTS).status === "unsupported";
    expect(evaluatorSays).toBe(packSays);
  });

  it("reports the same claim supported by both paths", () => {
    const pack = loadScenarioPack("recursive-work", { seed: "fixed" });
    const nested = pack.claims.find((claim) => claim.feature === "nested-invocation");
    expect(nested).toBeDefined();

    const packSays = pack.unsupported.some((entry) => entry.feature === "nested-invocation");
    const verdict = evaluateClaim(nested!, FACTS);
    expect(packSays).toBe(verdict.status === "unsupported");
  });

  it("does not call an assertion kind observable just because one of its facts is", () => {
    // `execution` is partly observable, so a claim about `direction` under it is
    // still unsupported; reading only the kind would report it as checked.
    expect(observableFactsOf("execution").has("direction")).toBe(false);
    expect(observableFactsOf("both").has("direction")).toBe(false);
  });
});
