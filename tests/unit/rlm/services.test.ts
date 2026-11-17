import { describe, expect, it } from "vitest";
import { RlmRuntime } from "../../../src/rlm/runtime.js";
import { buildRlmRuntime } from "../../../src/rlm/services.js";

describe("buildRlmRuntime", () => {
  it("builds a runtime whose depth comes from the host's parent chain", () => {
    const runtime = buildRlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({
        profileId: ref,
        provider: "stub",
        model: "stub-model",
        capabilities: ["tool_use"],
      }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => ["execution-root"],
      intersectScope: (_caller, requested) => requested,
      launchChild: async (request) => ({
        childExecutionId: `child-of-${request.callerExecutionId}`,
        probeRecordRefs: [],
        unresolved: [],
      }),
    });

    expect(runtime).toBeInstanceOf(RlmRuntime);
  });

  it("refuses a launch whose depth exceeds the limit", async () => {
    const runtime = buildRlmRuntime({
      limits: { maxDepth: 1, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({
        profileId: ref,
        provider: "stub",
        model: "stub-model",
        capabilities: ["tool_use"],
      }),
      callerScopeOf: () => "scope-main",
      // A chain of two means the caller is already at depth 2, past a limit of 1.
      parentChainOf: () => ["execution-root", "execution-parent"],
      intersectScope: (_caller, requested) => requested,
      launchChild: async () => {
        throw new Error("a limited launch must not start a child");
      },
    });

    const result = await runtime.invoke({
      requestId: "request-1",
      callerExecutionId: "execution-1",
      task: "investigate",
      modelProfileRef: "profile-child",
      selectedMaterialRefs: [],
      requestedScopeRef: "scope-child",
      parentToolCallId: "call-1",
    });

    expect(result.outcome).toBe("limited");
    expect(result.unresolved.length).toBeGreaterThan(0);
  });

  it("refuses a caller whose scope the host cannot resolve", async () => {
    const runtime = buildRlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({
        profileId: ref,
        provider: "stub",
        model: "stub-model",
        capabilities: ["tool_use"],
      }),
      callerScopeOf: () => undefined,
      parentChainOf: () => [],
      intersectScope: (_caller, requested) => requested,
      launchChild: async () => {
        throw new Error("an unresolvable caller must not start a child");
      },
    });

    const result = await runtime.invoke({
      requestId: "request-1",
      callerExecutionId: "execution-1",
      task: "investigate",
      modelProfileRef: "profile-child",
      selectedMaterialRefs: [],
      requestedScopeRef: "scope-child",
      parentToolCallId: "call-1",
    });

    expect(result.outcome).toBe("failed");
  });
});
