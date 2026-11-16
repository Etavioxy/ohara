import { describe, expect, it } from "vitest";
import { GoalHarness } from "../../../src/rlm/goal-harness.js";

describe("GoalHarness", () => {
  it("stages an assessment for settlement at the end of the turn", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });

    harness.assess({ outcome: "unfulfilled", unresolved: ["visa evidence"], nextDirection: "check the family route" });

    expect(harness.stagedAssessment()?.outcome).toBe("unfulfilled");
    expect(harness.roundsConsumed).toBe(0);
  });

  it("consumes one persisted round per automatic continuation", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "b" });

    harness.settleTurn();
    expect(harness.roundsConsumed).toBe(0);

    // The round is spent by the continuation that delivers it, not by the turn
    // that ended: a turn at the ceiling delivers nothing and must not spend one.
    harness.next();
    expect(harness.roundsConsumed).toBe(1);
  });

  it("delivers exactly as many continuations as the ceiling allows", () => {
    const harness = new GoalHarness({ roundCeiling: 2 });
    const delivered: number[] = [];

    for (let turn = 0; turn < 5; turn += 1) {
      harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: `direction ${String(turn)}` });
      harness.settleTurn();
      const next = harness.next();
      if (next.kind === "continue") delivered.push(next.round);
    }

    expect(delivered).toEqual([1, 2]);
  });

  it("does not consume a round when the goal is fulfilled", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    harness.assess({ outcome: "fulfilled", supportingRefs: ["ohara://report/r?revision=1"] });

    harness.settleTurn();

    expect(harness.roundsConsumed).toBe(0);
    expect(harness.fulfilled).toBe(true);
  });

  it("leaves the goal unfulfilled and the execution waiting when rounds are exhausted", () => {
    const harness = new GoalHarness({ roundCeiling: 1 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "b" });
    harness.settleTurn();
    harness.next();

    harness.assess({ outcome: "unfulfilled", unresolved: ["c"], nextDirection: "d" });
    harness.settleTurn();
    const next = harness.next();

    expect(next).toEqual({ kind: "exhausted", roundsConsumed: 1, roundCeiling: 1 });
    expect(harness.fulfilled).toBe(false);
  });

  it("does not infer fulfillment from a missing or malformed assessment", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });

    harness.settleTurn();

    expect(harness.fulfilled).toBe(false);
    expect(harness.stagedAssessment()).toBeUndefined();
  });

  it("rejects a malformed assessment rather than treating it as fulfilled", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });

    expect(() => harness.assess({ outcome: "fulfilled" } as never)).toThrow(/supporting/);
  });

  it("records a task label and reason without exposing checkpoint controls", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });

    const transition = harness.transition({ label: "gather evidence", reason: "the first source was unavailable" });

    expect(transition).toEqual({ label: "gather evidence", reason: "the first source was unavailable" });
    // The transition's value carries the label and the reason and nothing else,
    // so a checkpoint control cannot travel through it. Asserting on the
    // harness's own enumerable keys would be true of any class with private
    // fields and would say nothing about what the transition returns.
    expect(Object.keys(transition).sort()).toEqual(["label", "reason"]);
  });

  it("hands a continuation out once, not once per call", () => {
    // Two calls returning the same round deliver the same continuation twice:
    // the agent repeats the direction it already followed, and the round count
    // disagrees with what was actually delivered.
    const harness = new GoalHarness({ roundCeiling: 3 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "check the family route" });
    harness.settleTurn();

    expect(harness.next()).toEqual({ kind: "continue", round: 1, nextDirection: "check the family route" });
    expect(harness.next()).toEqual({ kind: "waiting", reason: "no_assessment" });
  });

  it("does not carry a settled direction past a turn that staged nothing", () => {
    // A turn that stages no assessment is not a request for another round. The
    // direction from the previous turn must not be handed out again as if the
    // agent had just proposed it.
    const harness = new GoalHarness({ roundCeiling: 3 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "first" });
    harness.settleTurn();
    harness.next();

    harness.settleTurn();

    expect(harness.next()).toEqual({ kind: "waiting", reason: "no_assessment" });
  });

  it("drops a pending direction when the goal is fulfilled", () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "first" });
    harness.settleTurn();
    harness.assess({ outcome: "fulfilled", supportingRefs: ["ohara://report/r?revision=1"] });
    harness.settleTurn();

    expect(harness.next()).toEqual({ kind: "fulfilled" });
  });

  it("reports exhaustion before it reports a pending continuation", () => {
    // The ceiling is checked first: a round that would exceed it is not
    // delivered, and the pending direction is left unfulfilled rather than
    // dropped.
    const harness = new GoalHarness({ roundCeiling: 1 });
    harness.assess({ outcome: "unfulfilled", unresolved: ["a"], nextDirection: "b" });
    harness.settleTurn();
    harness.next();
    harness.assess({ outcome: "unfulfilled", unresolved: ["c"], nextDirection: "d" });
    harness.settleTurn();

    expect(harness.next()).toEqual({ kind: "exhausted", roundsConsumed: 1, roundCeiling: 1 });
  });

  it("keeps the goal-round ceiling separate from recursive limits", () => {
    const harness = new GoalHarness({ roundCeiling: 2 });

    expect(harness.roundCeiling).toBe(2);
    expect(harness).not.toHaveProperty("maxDepth");
  });
});
