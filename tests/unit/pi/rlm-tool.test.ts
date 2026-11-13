import { describe, expect, it } from "vitest";
import { rlmTool } from "../../../src/pi/rlm-tool.js";
import type { RlmRuntime } from "../../../src/rlm/runtime.js";

interface Invoked {
  callerExecutionId: string;
  task: string;
  requestedScopeRef: string;
}

function runtimeWith(invoked: Invoked[], outcome: "completed" | "limited" | "failed"): RlmRuntime {
  return {
    async invoke(request: { callerExecutionId: string; task: string; requestedScopeRef: string }) {
      invoked.push({
        callerExecutionId: request.callerExecutionId,
        task: request.task,
        requestedScopeRef: request.requestedScopeRef,
      });
      return {
        invocationId: "invocation-1",
        outcome,
        probeRecordRefs: [],
        unresolved: outcome === "limited" ? ["the depth ceiling"] : [],
        ...(outcome === "completed" ? { reportRef: "ohara://report/child?revision=1" } : {}),
        ...(outcome === "failed" ? { error: { code: "child_launch_failed", message: "no session" } } : {}),
      };
    },
  } as unknown as RlmRuntime;
}

describe("rlmTool", () => {
  it("takes the caller from the session, not from the tool's arguments", async () => {
    const invoked: Invoked[] = [];
    const tool = rlmTool({ runtime: runtimeWith(invoked, "completed"), childProfileRef: "profile-child" });

    await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { task: "investigate the route", scopeRef: "scope-child" },
    );

    // A model that could name its own caller could name another execution's
    // authority, so the identity comes from the session.
    expect(invoked[0]?.callerExecutionId).toBe("execution-1");
    expect(invoked[0]?.task).toBe("investigate the route");
  });

  it("reports a limited launch as a failure with the unresolved work", async () => {
    const tool = rlmTool({ runtime: runtimeWith([], "limited"), childProfileRef: "profile-child" });

    const result = await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { task: "investigate", scopeRef: "scope-child" },
    );

    // A limited launch is not a completed one: the child did not run.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("limited");
  });

  it("reports a failed launch with its reason", async () => {
    const tool = rlmTool({ runtime: runtimeWith([], "failed"), childProfileRef: "profile-child" });

    const result = await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { task: "investigate", scopeRef: "scope-child" },
    );

    expect(result.isError).toBe(true);
    expect(result.content).toContain("no session");
  });

  it("returns the report reference of a completed launch", async () => {
    const tool = rlmTool({ runtime: runtimeWith([], "completed"), childProfileRef: "profile-child" });

    const result = await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { task: "investigate", scopeRef: "scope-child" },
    );

    expect(result.isError).toBeUndefined();
    expect(result.content).toBe("ohara://report/child?revision=1");
  });
});
