import { describe, expect, it } from "vitest";
import { RlmRuntime, RlmError, invocationStateOf, payloadHashOf as payloadHashFor } from "../../../src/rlm/runtime.js";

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
  parentToolCallId: "call-1",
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

  it("cancels an invocation and every descendant it owns", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);
    // A grandchild is reachable only through the child, so a one-level walk would
    // leave it running.
    const child = rlm.begin({ ...request, requestId: "request-child", callerExecutionId: "child-1" });
    const grandchild = rlm.begin({ ...request, requestId: "request-grandchild", callerExecutionId: "child-2" });
    rlm.linkChild(invocation.invocationId, "child-1");
    rlm.linkChild(child.invocationId, "child-2");

    await rlm.cancel(invocation.invocationId, "execution-1");

    expect(rlm.status(invocation.invocationId, "execution-1").state).toBe("cancelled");
    expect(rlm.status(child.invocationId, "child-1").state).toBe("cancelled");
    expect(rlm.status(grandchild.invocationId, "child-2").state).toBe("cancelled");
  });

  it("addresses only invocations owned by the caller", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    expect(() => rlm.status(invocation.invocationId, "another-caller")).toThrow(RlmError);
  });

  it("refuses a request ID that another caller already used", async () => {
    const rlm = runtime();
    rlm.begin(request);

    // Reusing the ID would otherwise hand the second caller the first one's
    // invocation and its result.
    expect(() => rlm.begin({ ...request, callerExecutionId: "another-caller" })).toThrow(RlmError);
  });

  it("refuses a request ID the same caller reuses with a different payload", async () => {
    // `docs/run-lifecycle.md` §Control actions: "A repeated request ID with the
    // same payload returns the recorded outcome; reuse with a different payload
    // fails." The caller identity alone cannot tell those apart.
    const rlm = runtime();
    rlm.begin(request);

    expect(() => rlm.begin({ ...request, task: "a different question" })).toThrow(/different payload/);
    expect(() => rlm.begin({ ...request, requestedScopeRef: "scope-other" })).toThrow(/different payload/);
  });

  it("returns the recorded invocation when the same caller repeats the same payload", async () => {
    const rlm = runtime();
    const first = rlm.begin(request);

    // The same request is the same invocation, not a conflict.
    expect(rlm.begin({ ...request }).invocationId).toBe(first.invocationId);
  });

  it("refuses an adopted record whose payload differs from the request", async () => {
    // A restart adopts a persisted invocation so it does not launch the child
    // again. Adopting one recorded for a different task would return a result
    // the caller never asked for.
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      findInvocation: () => ({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "settled",
        parentToolCallId: "call-1",
        payloadHash: "a-different-payload",
      }),
    });

    expect(() => rlm.begin(request)).toThrow(/different payload/);
  });

  it("retains a late result without settling a superseded caller generation", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);
    rlm.supersedeCaller("execution-1");

    await rlm.settle(invocation.invocationId, "execution-1", {
      outcome: "completed",
      reportRef: "ohara://report/late?revision=1",
    });

    expect(rlm.status(invocation.invocationId, "execution-1").state).toBe("retained");
  });

  it("persists a retained result so a restart can still inspect it", async () => {
    const recorded: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      recordInvocation: (record) => recorded.push(record.state),
      settleInvocation: async (record) => {
        await Promise.resolve();
        recorded.push(record.state);
      },
    });
    const invocation = rlm.begin(request);
    rlm.supersedeCaller("execution-1");

    await rlm.settle(invocation.invocationId, "execution-1", { outcome: "completed" });

    // A retained result is kept for inspection, so it has to survive the process
    // that retained it; otherwise the retention rule only holds in memory.
    expect(recorded).toEqual(["pending", "retained"]);
  });

  it("persists a settled result so a restart can deliver it", async () => {
    const recorded: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      recordInvocation: (record) => recorded.push(record.state),
      settleInvocation: async (record) => {
        await Promise.resolve();
        recorded.push(record.state);
      },
    });
    const invocation = rlm.begin(request);

    await rlm.settle(invocation.invocationId, "execution-1", { outcome: "completed" });

    // `docs/rlm-runtime.md` §Invocation Interface: a persisted result is
    // delivered to the reconstructed caller after a restart. A settled slot that
    // was never written has nothing to deliver.
    expect(recorded).toEqual(["pending", "settled"]);
  });

  it("settles only after the result payload is durable", async () => {
    // `docs/rlm-runtime.md` §Invocation Interface has `finish` stage the result:
    // a row that says settled must carry a reference that resolves. A settlement
    // that returns before its payload is written leaves a row a restart adopts
    // as an empty completion.
    let published = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      settleInvocation: async (record) => {
        await gate;
        published = record.state === "settled";
      },
    });
    const invocation = rlm.begin(request);

    const settled = rlm.settle(invocation.invocationId, "execution-1", { outcome: "completed" });
    let settleResolved = false;
    void settled.then(() => {
      settleResolved = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    // The payload is not durable yet, so the settlement has not completed: its
    // result is not returned to the caller before the write finishes.
    expect(settleResolved).toBe(false);
    expect(published).toBe(false);

    release();
    await settled;
    expect(published).toBe(true);
  });

  it("refuses to launch a child for a superseded caller", async () => {
    // Retaining a late result is what happens to work that already ran. A
    // superseded generation that is still allowed to start new work keeps acting
    // after the host replaced it, and the retention rule then only governs the
    // aftermath.
    const launched: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.requestId);
        return { childExecutionId: "child-1", probeRecordRefs: [], unresolved: [] };
      },
    });
    rlm.supersedeCaller("execution-1");

    const result = await rlm.invoke(request);

    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("superseded_caller");
    expect(launched).toEqual([]);
  });

  it("records the reuse assessment a caller passes before expanding an inquiry", async () => {
    // The contract has the caller assess reuse before it launches; an assessment
    // that reaches no record cannot be checked against what the child was told.
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      reuseAssessmentOf: () => ({ outcome: "investigate_new", supportedFindings: [] }),
    });

    await rlm.invoke({ ...request, reuseAssessmentRef: "ohara://assessment/a?revision=1" });

    expect(rlm.invocations()[0]?.reuseAssessmentRef).toBe("ohara://assessment/a?revision=1");
  });

  it("launches no child when the reuse assessment says the findings answer the request", async () => {
    // `docs/rlm-runtime.md` §Invocation Interface: "a direct-reuse result needs
    // no new child". An assessment that is recorded and then ignored spends a
    // child on a question the retained findings already answer.
    const launched: string[] = [];
    const persisted: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.task);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      reuseAssessmentOf: () => ({
        outcome: "reuse",
        supportedFindings: ["ohara://probe/finding-1?revision=1"],
      }),
      recordInvocation: (record) => persisted.push(record.state),
      settleInvocation: async (record) => {
        await Promise.resolve();
        persisted.push(record.state);
      },
    });

    const result = await rlm.invoke({ ...request, reuseAssessmentRef: "ohara://assessment/a?revision=1" });

    expect(launched).toEqual([]);
    expect(result.outcome).toBe("completed");
    // `docs/probe-retrieval.md` §Reuse Decision Harness: "`reuse` names the
    // supported findings adopted for the request." The assessment reference is
    // the decision, not the material it decided about.
    //
    // §Adoption records keeps findings and records apart — "`(probeId,
    // revision)`, finding references, and the resulting report/output
    // reference" — so a finding goes in its own field rather than into the one
    // that names Probe records.
    expect(result.supportedFindingRefs).toEqual(["ohara://probe/finding-1?revision=1"]);
    expect(result.probeRecordRefs).toEqual([]);
    // `docs/storage.md` §Schema defines durable invocation rows with their state
    // and result reference. A direct-reuse result that was never written leaves
    // the row `pending`, and a restart would treat a finished call as awaiting
    // reconciliation.
    expect(persisted).toEqual(["pending", "settled"]);
  });

  it("launches a child when the reuse assessment says the inquiry must expand", async () => {
    const launched: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.task);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      reuseAssessmentOf: () => ({ outcome: "supplement", supportedFindings: [] }),
    });

    await rlm.invoke({ ...request, reuseAssessmentRef: "ohara://assessment/a?revision=1" });

    // `supplement` adds the missing questions without discarding the supported
    // findings, so the inquiry does expand.
    expect(launched).toEqual(["investigate the visa route"]);
  });

  it("carries the supported findings into a supplementing launch", async () => {
    // `docs/rlm-runtime.md` §Invocation Interface: "It passes the assessment
    // reference and supported findings when supplementation or new investigation
    // is required." A child that received only the task would re-derive analysis
    // the caller had already established.
    const received: string[][] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        received.push(childRequest.supportedFindings);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      reuseAssessmentOf: () => ({
        outcome: "supplement",
        supportedFindings: ["ohara://probe/finding-1?revision=1"],
      }),
    });

    await rlm.invoke({ ...request, reuseAssessmentRef: "ohara://assessment/a?revision=1" });

    expect(received).toEqual([["ohara://probe/finding-1?revision=1"]]);
  });

  it("relaunches an adopted pending invocation whose child never launched", async () => {
    // The row is persisted before the launch, so a pending row with no child
    // identity is a launch the previous process never reached: running it now
    // cannot repeat a side effect, because nothing ran.
    const launched: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.task);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      findInvocation: () => ({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
        payloadHash: payloadHashFor(request),
      }),
    });

    const result = await rlm.invoke(request);

    expect(launched).toEqual(["investigate the visa route"]);
    expect(result.outcome).toBe("completed");
  });

  it("fails an adopted pending invocation whose child ran before the restart", async () => {
    // A pending row with a child identity is work whose child ran and died with
    // the process: its result was never staged, so there is nothing to deliver,
    // and launching a second child would repeat the side effects the first one
    // had.
    const launched: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.task);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      findInvocation: () => ({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
        payloadHash: payloadHashFor(request),
        childExecutionId: "child-from-the-previous-process",
      }),
    });

    const result = await rlm.invoke(request);

    expect(launched).toEqual([]);
    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("child_work_lost");
    expect(rlm.status("invocation-1", "execution-1").state).toBe("failed");
  });

  it("reports a decided invocation whose result cannot be resolved as unavailable", async () => {
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      findInvocation: () => ({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "settled",
        parentToolCallId: "call-1",
        payloadHash: payloadHashFor(request),
      }),
    });

    const result = await rlm.invoke(request);

    // The work happened, but its recorded outcome is not deliverable. A
    // synthesized completion would hand the caller a result it never received,
    // and a pending answer would wait for a reconciliation nothing will
    // perform.
    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("result_unavailable");
  });

  it("refuses to adopt a record recorded for a different native tool call", async () => {
    // The native tool call is part of what the request asks for: adopting a
    // record recorded for another call would pair a persisted result with the
    // wrong native call.
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      findInvocation: () => ({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "settled",
        parentToolCallId: "a-different-call",
        // The digest the previous process recorded for its own tool call.
        payloadHash: payloadHashFor({ ...request, parentToolCallId: "a-different-call" }),
      }),
    });

    expect(() => rlm.begin(request)).toThrow(/different payload/);
  });

  it("refuses a reuse assessment the host cannot resolve rather than treating it as a fresh inquiry", async () => {
    const launched: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async (childRequest) => {
        launched.push(childRequest.task);
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      reuseAssessmentOf: () => undefined,
    });

    const result = await rlm.invoke({ ...request, reuseAssessmentRef: "ohara://assessment/missing?revision=1" });

    // An unreadable assessment is not a fresh inquiry: launching here would
    // expand an inquiry whose reuse decision nobody can check.
    expect(launched).toEqual([]);
    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("unknown_reuse_assessment");
  });

  it("queues work at concurrency capacity instead of refusing it", async () => {
    // The contract distinguishes a limit (limited, with unresolved work) from
    // capacity (waits in a cancellable queue). Refusing at capacity reports work
    // that could have run as work that could not.
    const releases: (() => void)[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 8, maxRunnableChildren: 1 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: (childRequest) =>
        new Promise((settle) => {
          releases.push(() => {
            settle({ childExecutionId: `child-${childRequest.requestId}`, probeRecordRefs: [], unresolved: [] });
          });
        }),
    });

    const first = rlm.invoke({ ...request, requestId: "request-1" });
    await Promise.resolve();
    const second = rlm.invoke({ ...request, requestId: "request-2" });
    await Promise.resolve();

    // The second is waiting for a permit, not refused.
    expect(rlm.limits.launched).toBe(1);
    expect(rlm.limits.queued.length).toBe(1);

    releases[0]!();
    await first;
    await Promise.resolve();
    releases[1]!();

    expect((await second).outcome).toBe("completed");
  });

  it("retains the result in memory when its settlement could not be persisted", async () => {
    // A persistence failure must not represent the slot as settled: the record
    // stays pending-with-result, a retry returns the held result instead of
    // launching a second child, and the durable row stays pending for the
    // restart's own reconciliation.
    let launches = 0;
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => {
        launches += 1;
        return { childExecutionId: "child", probeRecordRefs: [], unresolved: [] };
      },
      settleInvocation: async () => {
        throw new Error("the record could not be published");
      },
    });

    await expect(rlm.invoke(request)).rejects.toThrow(/could not be published/);
    expect(launches).toBe(1);

    const invocationId = rlm.invocations()[0]?.invocationId;
    const retry = await rlm.invoke(request);

    expect(launches).toBe(1);
    expect(retry.outcome).toBe("completed");
    expect(rlm.status(invocationId ?? "", "execution-1").state).toBe("pending");
  });

  it("records a failed invocation with missing_result when the turn ends without one", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    await rlm.finishWithoutResult(invocation.invocationId, "execution-1");

    expect(rlm.status(invocation.invocationId, "execution-1").state).toBe("failed");
    expect(rlm.status(invocation.invocationId, "execution-1").result?.error?.code).toBe("missing_result");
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

  it("persists the invocation record before the launch and again when the slot is decided", async () => {
    const recorded: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      recordInvocation: (record) => recorded.push(record.state),
      settleInvocation: async (record) => {
        await Promise.resolve();
        recorded.push(record.state);
      },
    });

    await rlm.invoke(request);

    // `pending` first: a record written only once the child has run cannot stop
    // a restart from launching a second one, because the restart has nothing to
    // reconcile against until the first launch returns.
    expect(recorded).toEqual(["pending", "settled"]);
  });

  it("records the resolved profile with the invocation", async () => {
    const rlm = runtime();

    await rlm.invoke(request);

    expect(rlm.invocations()[0]?.profile).toMatchObject({ provider: "stub", model: "stub-model" });
  });

  it("keeps a partial report when the turn ends without a valid result", async () => {
    const rlm = runtime();
    const invocation = rlm.begin(request);

    await rlm.finishWithoutResult(invocation.invocationId, "execution-1", {
      reportRef: "ohara://report/partial?revision=1",
      unresolved: ["family route"],
    });

    expect(rlm.status(invocation.invocationId, "execution-1").result).toMatchObject({
      reportRef: "ohara://report/partial?revision=1",
      unresolved: ["family route"],
    });
  });
});

describe("invocationStateOf", () => {
  it("accepts every state the runtime writes", async () => {
    // The validator guards the adoption path: the states it accepts must cover
    // the states the runtime actually writes, which is observed here by driving
    // a real runtime through a settle and a cancel and reading back what it
    // persisted — not by asserting identity on a hard-coded list.
    const written: string[] = [];
    const rlm = new RlmRuntime({
      limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
      resolveProfile: (ref) => ({ profileId: ref, provider: "stub", model: "stub-model", capabilities: [] }),
      callerScopeOf: () => "scope-main",
      parentChainOf: () => [],
      intersectScope: (_caller: string, requested: string) => requested,
      launchChild: async () => ({ childExecutionId: "child", probeRecordRefs: [], unresolved: [] }),
      recordInvocation: (record) => written.push(record.state),
      settleInvocation: async (record) => {
        await Promise.resolve();
        written.push(record.state);
      },
    });
    const settled = rlm.begin(request);
    await rlm.settle(settled.invocationId, "execution-1", { outcome: "completed" });
    const cancelled = rlm.begin({ ...request, requestId: "request-cancel", callerExecutionId: "execution-2" });
    await rlm.cancel(cancelled.invocationId, "execution-2");

    for (const state of written) {
      expect(invocationStateOf(state)).toBe(state);
    }
    expect(written).toContain("pending");
    expect(written).toContain("settled");
    expect(written).toContain("cancelled");
  });

  it("refuses a persisted state the runtime does not define", () => {
    // A row written by an older build, or corrupted, names no protocol
    // position. Adopting it as a decided slot would deliver a result the
    // runtime never recorded, so it is refused rather than asserted.
    expect(() => invocationStateOf("abandoned")).toThrow(RlmError);
    expect(() => invocationStateOf("")).toThrow(/not one this runtime defines/);
  });
});
