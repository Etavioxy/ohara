import { describe, expect, it } from "vitest";
import { rlmTool } from "../../../src/pi/rlm-tool.js";
import type { RlmRuntime } from "../../../src/rlm/runtime.js";

interface Invoked {
  callerExecutionId: string;
  task: string;
  requestedScopeRef: string;
}

function runtimeWith(
  invoked: Invoked[],
  outcome: "completed" | "limited" | "failed" | "reconciliation_pending",
): RlmRuntime {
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
        ...(outcome === "reconciliation_pending"
          ? { error: { code: "reconciliation_pending", message: "awaits reconciliation" } }
          : {}),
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

  it("reports an invocation awaiting reconciliation as neither completed nor failed", async () => {
    // `docs/rlm-runtime.md` §Invocation Interface: reconciliation "delivers a
    // persisted result to the reconstructed caller as ordinary follow-up input,
    // never as an unpaired native tool result." Reporting this as completed
    // would hand the caller a result it never received.
    const tool = rlmTool({ runtime: runtimeWith([], "reconciliation_pending"), childProfileRef: "profile-child" });

    const result = await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { task: "investigate", scopeRef: "scope-child" },
    );

    expect(result.isError).toBe(true);
    expect(result.content).toContain("awaits reconciliation");
    expect(result.content).not.toContain("completed");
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

function recordingRuntime(calls: string[]): RlmRuntime {
  return {
    async invoke() {
      return { invocationId: "invocation-1", outcome: "completed", probeRecordRefs: [], unresolved: [] };
    },
    status(invocationId: string, callerExecutionId: string) {
      calls.push(`status:${invocationId}:${callerExecutionId}`);
      return { invocationId, callerExecutionId, requestId: "r", depth: 1, state: "settled" };
    },
    cancel(invocationId: string, callerExecutionId: string) {
      calls.push(`cancel:${invocationId}:${callerExecutionId}`);
      return { invocationId, callerExecutionId, requestId: "r", depth: 1, state: "cancelled" };
    },
    settle(invocationId: string, callerExecutionId: string, result: { outcome: string }) {
      calls.push(`settle:${invocationId}:${callerExecutionId}:${result.outcome}`);
      return { invocationId, callerExecutionId, requestId: "r", depth: 1, state: "settled" };
    },
  } as unknown as RlmRuntime;
}

describe("rlmTool operations", () => {
  it("declares the operations the contract names", () => {
    const tool = rlmTool({ runtime: recordingRuntime([]), childProfileRef: "profile-child" });
    const properties = (tool.parameters as { properties: Record<string, unknown> }).properties;

    // `status` and `cancel` address an invocation the caller owns; a `finish`
    // that carries a result is how a child settles its own slot.
    expect(Object.keys(properties)).toContain("operation");
  });

  it("addresses status and cancel with the session's own identity", async () => {
    const calls: string[] = [];
    const tool = rlmTool({ runtime: recordingRuntime(calls), childProfileRef: "profile-child" });
    const context = { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } };

    await tool.execute(context, { operation: "status", invocationId: "invocation-9" } as never);
    await tool.execute(context, { operation: "cancel", invocationId: "invocation-9" } as never);

    // The caller is the session, so a model cannot address another execution's
    // invocation by naming it.
    expect(calls).toEqual(["status:invocation-9:execution-1", "cancel:invocation-9:execution-1"]);
  });

  it("settles a child's own slot through finish, with the staged result", async () => {
    const calls: string[] = [];
    const tool = rlmTool({ runtime: recordingRuntime(calls), childProfileRef: "profile-child" });
    const context = { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } };

    const result = await tool.execute(context, {
      operation: "finish",
      invocationId: "invocation-9",
      outcome: "completed",
      reportRef: "ohara://report/child?revision=1",
      unresolved: ["the second source"],
    } as never);

    expect(calls).toEqual(["settle:invocation-9:execution-1:completed"]);
    expect(result.isError).toBeUndefined();
  });

  it("rejects an operation it does not declare", async () => {
    const tool = rlmTool({ runtime: recordingRuntime([]), childProfileRef: "profile-child" });

    const result = await tool.execute(
      { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
      { operation: "spawn", task: "x" } as never,
    );

    expect(result.isError).toBe(true);
  });
});
