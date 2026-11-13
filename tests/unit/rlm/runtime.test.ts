import { describe, expect, it } from "vitest";
import { RlmRuntime, RlmError } from "../../../src/rlm/runtime.js";

function runtime(): RlmRuntime {
  return new RlmRuntime({
    limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
    resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: ["tool_use"] }),
    callerScopeOf: () => "scope-main",
    parentChainOf: () => [],
    intersectScope: (_caller: string, requested: string) => requested,
    launchChild: async (request) => ({
      childExecutionId: `child-of-${request.callerExecutionId}`,
      reportRef: "ohara://report/child-report?revision=1",
      probeRecordRefs: [],
      unresolved: [],
    }),
  });
}

const request = {
  requestId: "request-1",
  callerExecutionId: "execution-1",
  task: "investigate the visa route",
  modelProfileRef: "profile-child",
  selectedMaterialRefs: [],
  requestedScopeRef: "scope-child",
};

describe("RlmRuntime", () => {
  it("returns the child result to its caller and records the invocation", async () => {
    const rlm = runtime();

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("completed");
    expect(result.reportRef).toBe("ohara://report/child-report?revision=1");
    expect(rlm.invocations()).toHaveLength(1);
  });

  it("keeps the caller's runnable permit while it awaits the child", async () => {
    // The concurrency limit is only reachable if a launch keeps the permit it
    // took. Releasing it around the child call would refund every launch and make
    // the limit unenforceable.
    let runnableDuringChild: number | undefined;
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 1 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: ["tool_use"] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (request) => {
        // While the child runs, the caller's permit is still held, so a second
        // launch cannot start.
        runnableDuringChild = rlm.limits.runnable;
        return {
          childExecutionId: `child-of-${request.callerExecutionId}`,
          probeRecordRefs: [],
          unresolved: [],
        };
      },
    });

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("completed");
    expect(runnableDuringChild).toBe(1);
    expect(rlm.limits.runnable).toBe(0);
  });

  it("records depth from the persisted parent chain rather than the model", async () => {
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: ["tool_use"] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => ["root"],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (launch) => ({
        childExecutionId: `child-of-${launch.callerExecutionId}`,
        reportRef: "ohara://report/child-report?revision=1",
        probeRecordRefs: [],
        unresolved: [],
      }),
    });

    await rlm.invoke(request);

    expect(rlm.invocations()[0]?.depth).toBe(1);
  });

  it("returns limited with unresolved work at the depth ceiling", async () => {
    const rlm = new RlmRuntime({
      limits: { maxDepth: 1, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => ["root", "child"],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => {
        throw new Error("must not launch");
      },
    });

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("limited");
    expect(result.unresolved.length).toBeGreaterThan(0);
  });

  it("fails explicitly when the profile cannot satisfy a required capability", async () => {
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: () => ({ profileId: "p", provider: "stub", model: "m", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => {
        throw new Error("must not launch");
      },
    });

    const result = await rlm.invoke({ ...request, requiredCapabilities: ["vision"] });

    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("missing_capability");
  });

  it("creates no child session when the launch is rejected", async () => {
    let launched = false;
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: () => ({ profileId: "p", provider: "stub", model: "m", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: () => {
        throw new RlmError("scope_widening", "a child cannot widen its caller's scope");
      },
      launchChild: async () => {
        launched = true;
        throw new Error("unreachable");
      },
    });

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("failed");
    expect(launched).toBe(false);
  });

  it("settles a result slot once and returns the recorded result on replay", async () => {
    const rlm = runtime();

    const first = await rlm.invoke(request);
    const second = await rlm.invoke(request);

    expect(second).toEqual(first);
    expect(rlm.invocations()).toHaveLength(1);
  });

  it("propagates cancellation to owned descendants", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    rlm.cancel(invocation.invocationId);

    expect(rlm.status(invocation.invocationId).state).toBe("cancelled");
  });

  it("addresses only invocations owned by the caller", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    expect(() => rlm.status(invocation.invocationId, "another-caller")).toThrow(RlmError);
  });

  it("retains a late result without settling a superseded caller generation", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);
    rlm.supersedeCaller("execution-1");

    rlm.settle(invocation.invocationId, { outcome: "completed", reportRef: "ohara://report/late?revision=1" });

    expect(rlm.status(invocation.invocationId).state).toBe("retained");
  });

  it("records a failed invocation with missing_result when the turn ends without one", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    rlm.finishWithoutResult(invocation.invocationId);

    expect(rlm.status(invocation.invocationId).state).toBe("failed");
    expect(rlm.status(invocation.invocationId).result?.error?.code).toBe("missing_result");
  });

  it("does not treat a completed invocation as proof that the caller's goal is complete", async () => {
    const rlm = runtime();

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("completed");
    expect(result).not.toHaveProperty("goalFulfilled");
  });
});

describe("RlmRuntime caller authority", () => {
  it("refuses a caller whose scope cannot be resolved", async () => {
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => undefined,
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => {
        throw new Error("must not launch");
      },
    });

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("unknown_caller");
  });

  it("intersects the caller's own scope rather than the execution identity", async () => {
    const seen: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-of-caller",
      parentChainOf: () => [],
      intersectScope: (callerScopeRef, requested) => {
        seen.push(`${callerScopeRef}->${requested}`);
        return requested;
      },
      launchChild: async (launch) => ({
        childExecutionId: "child",
        probeRecordRefs: [],
        unresolved: [],
        scopeRef: launch.scopeRef,
      }),
    });

    await rlm.invoke(request);

    expect(seen).toEqual(["scope-of-caller->scope-child"]);
  });

  it("persists the invocation record when the slot is decided", async () => {
    const recorded: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      recordInvocation: (record) => recorded.push(record.state),
    });

    await rlm.invoke(request);

    expect(recorded).toEqual(["settled"]);
  });

  it("records the resolved profile with the invocation", async () => {
    const rlm = runtime();

    await rlm.invoke(request);

    expect(rlm.invocations()[0]?.profile).toMatchObject({ provider: "stub", model: "stub-model" });
  });

  it("keeps a partial report when the turn ends without a valid result", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    rlm.finishWithoutResult(invocation.invocationId, {
      reportRef: "ohara://report/partial?revision=1",
      unresolved: ["family route"],
    });

    expect(rlm.status(invocation.invocationId).result).toMatchObject({
      reportRef: "ohara://report/partial?revision=1",
      unresolved: ["family route"],
    });
  });
});
