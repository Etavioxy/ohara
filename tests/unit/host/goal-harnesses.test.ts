import { describe, expect, it } from "vitest";
import { GoalHarnesses, type GoalRoundRecord, type GoalRoundStore } from "../../../src/host/goal-harnesses.js";

/** An in-memory stand-in for the durable goal table. */
function roundStore(initial: GoalRoundRecord[] = []): GoalRoundStore & { rows: Map<string, GoalRoundRecord> } {
  const rows = new Map(initial.map((row) => [row.executionId, row]));
  return {
    rows,
    readGoal: (executionId) => rows.get(executionId),
    recordGoal: (row) => {
      rows.set(row.executionId, row);
    },
  };
}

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

/**
 * `docs/rlm-runtime.md` §Goal Harness: "automatic continuation consumes a
 * persisted goal round before delivering the next prompt." A count that lived
 * only in this process would reset on restart, so a goal that had spent its
 * ceiling would silently get a fresh one.
 */
describe("persisted goal rounds", () => {
  it("writes the rounds an execution has spent", () => {
    const store = roundStore();
    const harnesses = new GoalHarnesses({ roundCeiling: 3, store });
    const harness = harnesses.for("execution-1");
    harness.assess({ outcome: "unfulfilled", unresolved: ["more"], nextDirection: "keep going" });
    harness.settleTurn();
    harness.next();

    harnesses.persist("execution-1");

    expect(store.rows.get("execution-1")).toEqual({
      executionId: "execution-1",
      roundsConsumed: 1,
      roundCeiling: 3,
    });
  });

  it("resumes the budget a goal had already spent", () => {
    const store = roundStore([{ executionId: "execution-1", roundsConsumed: 2, roundCeiling: 3 }]);
    const harnesses = new GoalHarnesses({ roundCeiling: 3, store });

    // A restart that began at zero would hand this goal a third round it had
    // already spent.
    expect(harnesses.for("execution-1").roundsConsumed).toBe(2);
  });

  it("keeps the configured ceiling rather than the stored one", () => {
    const store = roundStore([{ executionId: "execution-1", roundsConsumed: 1, roundCeiling: 9 }]);
    const harnesses = new GoalHarnesses({ roundCeiling: 3, store });

    // The deployment's current setting is the authority; a stored number would
    // let an old file outlive an edit to it.
    expect(harnesses.for("execution-1").roundCeiling).toBe(3);
  });

  it("starts a goal with no record at zero", () => {
    const harnesses = new GoalHarnesses({ roundCeiling: 3, store: roundStore() });

    expect(harnesses.for("execution-1").roundsConsumed).toBe(0);
  });

  it("writes nothing for an execution it never created", () => {
    const store = roundStore();
    const harnesses = new GoalHarnesses({ roundCeiling: 3, store });

    harnesses.persist("execution-1");

    // Persisting an unknown execution would create a row for a goal that does
    // not exist, and a later `for` would then restore rounds nothing spent.
    expect(store.rows.size).toBe(0);
  });
});
