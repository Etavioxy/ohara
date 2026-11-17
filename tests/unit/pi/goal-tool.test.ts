import { describe, expect, it } from "vitest";
import { goalTool } from "../../../src/pi/goal-tool.js";
import { GoalHarness } from "../../../src/rlm/goal-harness.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";

/**
 * `docs/rlm-runtime.md` §Goal Harness: "The `goal` tool exposes `assess` and
 * `transition`." "`assess` stages the agent's goal judgment for settlement at the
 * end of the turn." "The runtime validates the assessment structure, not the truth
 * of its analysis. Missing or malformed assessments do not imply fulfillment."
 */

const context: ApplicationToolContext = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
};

function harnessOf(harness: GoalHarness | undefined) {
  return () => harness;
}

describe("goalTool", () => {
  it("stages a fulfilled assessment without settling it", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, {
      operation: "assess",
      outcome: "fulfilled",
      supportingRefs: ["ohara://report/child?revision=1"],
    } as never);

    expect(result.isError).toBeUndefined();
    // Staged, not settled: settlement belongs to the end of the turn, so a tool
    // call in the middle of one cannot end the goal.
    expect(harness.stagedAssessment()).toEqual({
      outcome: "fulfilled",
      supportingRefs: ["ohara://report/child?revision=1"],
    });
    expect(harness.fulfilled).toBe(false);
  });

  it("stages an unfulfilled assessment with its unresolved work and direction", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    await tool.execute(context, {
      operation: "assess",
      outcome: "unfulfilled",
      unresolved: ["the second source"],
      nextDirection: "read the second source",
    } as never);

    expect(harness.stagedAssessment()).toEqual({
      outcome: "unfulfilled",
      unresolved: ["the second source"],
      nextDirection: "read the second source",
    });
  });

  it("refuses a fulfilled assessment that names no supporting result", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, { operation: "assess", outcome: "fulfilled" } as never);

    // A fulfilled claim with nothing behind it is the malformed assessment the
    // contract says must not read as fulfillment.
    expect(result.isError).toBe(true);
    expect(harness.stagedAssessment()).toBeUndefined();
    expect(harness.fulfilled).toBe(false);
  });

  it("refuses an assessment whose outcome is neither fulfilled nor unfulfilled", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, { operation: "assess", outcome: "probably" } as never);

    expect(result.isError).toBe(true);
    expect(harness.stagedAssessment()).toBeUndefined();
  });

  it("records a transition with its label and reason", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, {
      operation: "transition",
      label: "read the second source",
      reason: "the first source did not settle the question",
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.details).toEqual({
      label: "read the second source",
      reason: "the first source did not settle the question",
    });
  });

  it("refuses a transition that does not state why the task changed", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, { operation: "transition", label: "read the second source" } as never);

    // The reason is the observable signal the Checkpoint Hook consumes; a
    // transition without one records a change nobody can explain.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("reason");
  });

  it("refuses an operation it does not declare", async () => {
    const harness = new GoalHarness({ roundCeiling: 3 });
    const tool = goalTool({ harnessOf: harnessOf(harness) });

    const result = await tool.execute(context, { operation: "checkpoint" } as never);

    // A tool that could take a checkpoint would let the model decide where its
    // own history forks.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("checkpoint");
  });

  it("refuses a session the host did not launch", async () => {
    const tool = goalTool({ harnessOf: harnessOf(undefined) });

    const result = await tool.execute(context, {
      operation: "assess",
      outcome: "fulfilled",
      supportingRefs: ["ohara://report/child?revision=1"],
    } as never);

    // Handing an unknown execution a fresh harness would reset a ceiling by
    // being asked about the wrong execution.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("no goal harness");
  });
});
