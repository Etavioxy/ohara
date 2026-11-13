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

    expect(harness.roundsConsumed).toBe(1);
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
    expect(Object.keys(harness)).not.toContain("checkpoint");
  });

  it("keeps the goal-round ceiling separate from recursive limits", () => {
    const harness = new GoalHarness({ roundCeiling: 2 });

    expect(harness.roundCeiling).toBe(2);
    expect(harness).not.toHaveProperty("maxDepth");
  });
});
