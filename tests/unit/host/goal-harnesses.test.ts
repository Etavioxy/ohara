import { describe, expect, it } from "vitest";
import { GoalHarnesses } from "../../../src/host/goal-harnesses.js";

/**
 * `docs/rlm-runtime.md` §Goal Harness: "For an unfulfilled goal, automatic
 * continuation consumes a persisted goal round before delivering the next
 * prompt." "The ceiling is configured separately from recursive limits."
 *
 * The harness is per session: one execution's rounds are not another's, and a
 * shared harness would let two executions consume each other's budget.
 */

describe("GoalHarnesses", () => {
  it("gives each execution its own harness", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 3 });

    expect(harnesses.for("execution-1")).not.toBe(harnesses.for("execution-2"));
  });

  it("returns the same harness for the same execution", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 3 });

    // A second call must not reset the rounds the first one consumed.
    expect(harnesses.for("execution-1")).toBe(harnesses.for("execution-1"));
  });

  it("does not let one execution spend another's rounds", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 1 });
    const first = harnesses.for("execution-1");
    first.assess({ outcome: "unfulfilled", unresolved: ["more"], nextDirection: "keep going" });
    first.settleTurn();
    expect(first.next()).toMatchObject({ kind: "continue", round: 1 });

    const second = harnesses.for("execution-2");
    second.assess({ outcome: "unfulfilled", unresolved: ["more"], nextDirection: "keep going" });
    second.settleTurn();

    // The second execution has its own ceiling, not the first one's spent round.
    expect(second.next()).toMatchObject({ kind: "continue", round: 1 });
  });

  it("honours the configured ceiling", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 4 });

    expect(harnesses.for("execution-1").roundCeiling).toBe(4);
  });

  it("finds a harness without creating one", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 3 });

    // A tool call from an execution the host never launched must be refused
    // rather than given a fresh harness, which would have consumed no rounds.
    expect(harnesses.find("execution-1")).toBeUndefined();
    expect(harnesses.for("execution-1")).toBeDefined();
    expect(harnesses.find("execution-1")).toBeDefined();
  });

  it("drops a harness when its generation is replaced", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 3 });
    const original = harnesses.for("execution-1");

    harnesses.forget("execution-1");

    expect(harnesses.find("execution-1")).toBeUndefined();
    expect(harnesses.for("execution-1")).not.toBe(original);
  });
});
