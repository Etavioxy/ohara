import { describe, expect, it } from "vitest";
import { ControlService, ControlError, type ControlServiceOptions } from "../../../src/run/control.js";
import { CheckpointService } from "../../../src/run/checkpoints.js";

const actor = { principalId: "user-1" };

function service(options: Partial<ControlServiceOptions> = {}): ControlService {
  return new ControlService({ readInput: () => "input", ...options });
}

/**
 * The request log as the control service now uses it: claimed before the effect, completed
 * after. A harness that only wrote on completion could not represent a crash in between,
 * which is the case the identity exists for.
 */
function memoryRequests(entries: Map<string, { payloadHash: string; resultRef: string; state?: string }>) {
  return {
    read: (requestId: string) => entries.get(requestId),
    claim: (entry: { requestId: string; payloadHash: string }) => {
      entries.set(entry.requestId, { payloadHash: entry.payloadHash, resultRef: "{}", state: "claimed" });
    },
    // The state the caller records is kept. A double that wrote `completed` regardless would
    // hide the difference the service exists to make: a refused request is `failed`, and a
    // reader that trusts the state must see that.
    complete: (requestId: string, entry: { state: string; resultRef: string }) => {
      const existing = entries.get(requestId);
      entries.set(requestId, { payloadHash: existing?.payloadHash ?? "", resultRef: entry.resultRef, state: entry.state });
    },
  };
}

describe("ControlService", () => {
  it("does not overwrite a live identity through host registration", async () => {
    const control = service();
    control.registerHostedExecution({ executionId: "child-1", generation: "original", state: "waiting", revision: 3 });
    expect(() => control.registerHostedExecution({ executionId: "child-1", generation: "replacement", state: "running", revision: 1 }))
      .toThrow("already registered");
    expect(control.stateOf("child-1")).toBe("waiting");
    expect(control.generationOf("child-1")).toBe("original");
    expect(control.revisionOf("child-1")).toBe(3);
  });

  it("tracks an internally registered child without starting or resuming work", async () => {
    const control = service();
    control.registerHostedExecution({ executionId: "child-1", generation: "opaque-generation", state: "running", revision: 7 });

    expect(control.stateOf("child-1")).toBe("running");
    expect(control.generationOf("child-1")).toBe("opaque-generation");
    expect(control.revisionOf("child-1")).toBe(7);
    expect(control.startPending("child-1")).toBe(false);
    control.settleExecution("child-1", "completed");
    expect(control.stateOf("child-1")).toBe("completed");
    expect(control.revisionOf("child-1")).toBe(8);
  });

  it("accepts a start action and allocates a new main execution identity", async () => {
    const control = service();

    const result = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "ohara://material/about-me?revision=1", whitherRef: "ohara://material/whither?revision=1" },
    });

    expect(result.accepted).toBe(true);
    expect(result.state).toBe("running");
    expect(result.executionId).toBeDefined();
  });

  it("starts the work an accepted start describes, with the resolved inputs", async () => {
    const started: { executionId: string; aboutMe: string; whither: string; prompt: string }[] = [];
    const control = new ControlService({
      readInput: (reference) => (reference.includes("about-me") ? "about me body" : "whither body"),
      startExecution: (request) => started.push(request),
    });

    const result = await control.submit({
      requestId: "request-1",
      actor,
      action: {
        kind: "start",
        aboutMeRef: "ohara://material/about-me?revision=1",
        whitherRef: "ohara://material/whither?revision=1",
        prompt: "plan the trip",
      },
    });

    // The work starts only after the caller has recorded the execution row, so
    // submit alone does not start it.
    expect(started).toHaveLength(0);
    expect(control.startPending(result.executionId!)).toBe(true);

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      executionId: result.executionId,
      aboutMe: "about me body",
      whither: "whither body",
      prompt: "plan the trip",
    });
  });

  it("starts the work only once, so a replayed request does not start it again", async () => {
    let count = 0;
    const control = new ControlService({
      readInput: () => "input",
      startExecution: () => {
        count += 1;
      },
    });

    const result = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(control.startPending(result.executionId!)).toBe(true);
    expect(control.startPending(result.executionId!)).toBe(false);
    expect(count).toBe(1);
  });

  it("does not start work when an input is unreadable", async () => {
    let started = false;
    const control = new ControlService({
      readInput: () => undefined,
      startExecution: () => {
        started = true;
      },
    });

    await expect(control.submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
      }),).rejects.toThrow(/not readable/);
    expect(started).toBe(false);
  });

  it("returns the recorded outcome for a repeated request with the same payload", async () => {
    const control = service();
    const action = {
      requestId: "request-1",
      actor,
      action: { kind: "start" as const, aboutMeRef: "a", whitherRef: "w" },
    };

    const first = await control.submit(action);
    const second = await control.submit(action);

    // Both awaited: comparing the returned promises would compare two distinct objects and
    // the assertion would pass whatever the service did. `docs/run-lifecycle.md` §Control
    // actions: "A repeated request ID with the same payload returns the recorded outcome."
    expect(second).toEqual(first);
    expect(second.executionId).toBe(first.executionId);
  });

  it("claims the identity before the first suspension, so a concurrent retry cannot run twice", async () => {
    // `submit` became asynchronous when a resume gained something real to await. The claim
    // is written first, before that suspension, which is what keeps the property the
    // synchronous version had by construction: two callers racing on one request ID find the
    // identity already claimed. `docs/run-lifecycle.md` §Control actions: "A repeated request
    // ID with the same payload returns the recorded outcome; reuse with a different payload
    // fails."
    const entries = new Map<string, { payloadHash: string; resultRef: string; state?: string }>();
    const requests = memoryRequests(entries);
    let applied = 0;
    const control = service({
      requests,
      resumeCheckpoint: async () => {
        applied += 1;
        // Yields mid-action, which is the window the claim has to cover.
        await Promise.resolve();
        return { branchSessionPath: "/tmp/branch.jsonl", continuationRef: "ohara://context/c?revision=1" };
      },
    });
    const started = await control.submit({
      requestId: "start-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const resume = {
      requestId: "resume-1",
      actor,
      action: { kind: "resume" as const, executionId: started.executionId!, checkpointId: "checkpoint-1" },
    };

    const results = await Promise.allSettled([control.submit(resume), control.submit(resume)]);

    // The two contracts are different and this is the case that separates them.
    //
    // A *concurrent* retry meets `state: "claimed"` — an outcome that has not been recorded
    // yet — and `docs/storage.md`: "A crash between an external effect and its native result
    // is preserved as an unresolved action, not inferred success." So it is refused as
    // unresolved rather than answered, and the effect runs once.
    expect(applied).toBe(1);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: "unresolved_request" });

    // The *sequential* retry, after the outcome landed, gets the recorded outcome itself:
    // "a repeated request ID with the same payload returns the recorded outcome"
    // (`docs/run-lifecycle.md` §Control actions). Asserting only that something fulfilled
    // would pass even if this returned a different action's result.
    const replayed = await control.submit(resume);
    expect(replayed).toEqual(fulfilled[0]!.status === "fulfilled" ? fulfilled[0]!.value : undefined);
    expect(replayed.requestId).toBe("resume-1");
    expect(applied, "the replay must not run the effect again").toBe(1);
  });

  it("records a refused action as failed rather than leaving the claim open", async () => {
    // The claim is durable and written before the effect, so an action that throws after
    // claiming has to say what became of it. Left `claimed`, every retry would be answered
    // `unresolved_request` — a request nobody could ever resolve. A resume awaits the
    // superseded writer and can now throw at exactly that point.
    const entries = new Map<string, { payloadHash: string; resultRef: string; state?: string }>();
    const requests = memoryRequests(entries);
    const control = service({
      requests,
      resumeCheckpoint: () => {
        throw Object.assign(new Error("the superseded session would not stop"), { code: "checkpoint_unusable" });
      },
    });
    const started = await control.submit({
      requestId: "start-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(
      control.submit({
        requestId: "resume-1",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      }),
    ).rejects.toThrow(/would not stop/);

    // The row says `failed`, not `claimed`: a claim with a failure payload would still be
    // reported as unresolved by a reader that trusts the state.
    expect(entries.get("resume-1")?.state).toBe("failed");
    const stored = JSON.parse(entries.get("resume-1")!.resultRef) as {
      accepted: boolean;
      code: string;
      message: string;
      effect?: { supersededGenerationStopped?: boolean };
    };
    expect(stored.accepted).toBe(false);
    // The refusal keeps its own code and message, so a retry learns what the first caller
    // learned rather than receiving a success-shaped shell.
    // `rejected_action`, because that is the code `ControlService` reports for a refused
    // resume: the checkpoint's own code stays inside the service, and a caller acts on the
    // control-level one.
    expect(stored.code).toBe("rejected_action");
    expect(stored.message).toMatch(/would not stop/);

    // And a retry is refused the same way rather than returning that shell as an outcome.
    await expect(
      control.submit({
        requestId: "resume-1",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      }),
    ).rejects.toThrow(/would not stop/);
  });

  it("moves the execution to stopped when a resume stopped it and construction failed", async () => {
    // Driven through the real checkpoint service with only branch construction substituted,
    // because that is the path a host takes: the effect travels from `CheckpointService`
    // through `ControlError` to the execution row. An injected failure that already carried
    // `effect` would test the catch block against a shape it never actually receives — which
    // is exactly how the flag went missing through `#resumeBranch` in the first place.
    //
    // The state matters: the request row and the execution row describe the same execution.
    // A refusal that stopped the superseded generation cannot leave the execution saying
    // `running`, which would name work nobody is doing.
    const checkpoints = new CheckpointService({
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
      constructBranch: () => {
        throw new Error("the SDK refused the file");
      },
    });
    const checkpoint = checkpoints.capture({
      kind: "continuation",
      runId: "run-1",
      generation: "1",
      sessionPositions: [{
        executionId: "run-1",
        sessionId: "session-1",
        observedEntryId: "entry-2",
        resumeEntryId: "entry-2",
        snapshotRef: "ohara://session_entry/session-1/entry-2?revision=1",
      }],
      continuationRef: "ohara://context/run?revision=1",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });
    let stopped = false;
    const control = service({
      resumeCheckpoint: (executionId, checkpointId, actor, currentRevision) =>
        checkpoints.resume({
          checkpointId,
          expectedRevision: 1,
          currentRevision,
          authorize: () => true,
          stopGeneration: () => {
            stopped = true;
          },
          startGeneration: () => {},
        }),
    });
    const started = await control.submit({
      requestId: "start-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(
      control.submit({
        requestId: "resume-1",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: checkpoint.checkpointId },
      }),
    ).rejects.toThrow(/construction failed/);

    expect(stopped, "the resume never reached the stop this test is about").toBe(true);
    expect(control.stateOf(started.executionId!)).toBe("stopped");
    // The revision advanced, because a state change is a transition and a reader decides
    // what it has not seen from the revision.
    expect(control.revisionOf(started.executionId!)).toBeGreaterThan(started.revision ?? 0);
  });

  it("records stopping, not stopped, when a resume detached the session without confirming the stop", async () => {
    // `docs/run-lifecycle.md` §Execution states keeps an unacknowledged stop at `stopping`
    // rather than settling it. The session left the driver map, but its writer was never
    // confirmed idle — so the execution is not stopped, and recording it as stopped would
    // name a termination nobody observed.
    const checkpoints = new CheckpointService({
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
      constructBranch: () => "/tmp/branch.jsonl",
    });
    const checkpoint = checkpoints.capture({
      kind: "continuation",
      runId: "run-1",
      generation: "1",
      sessionPositions: [{
        executionId: "run-1",
        sessionId: "session-1",
        observedEntryId: "entry-2",
        resumeEntryId: "entry-2",
        snapshotRef: "ohara://session_entry/session-1/entry-2?revision=1",
      }],
      continuationRef: "ohara://context/run?revision=1",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });
    const control = service({
      resumeCheckpoint: (executionId, checkpointId, actor, currentRevision) =>
        checkpoints.resume({
          checkpointId,
          expectedRevision: 1,
          currentRevision,
          authorize: () => true,
          stopGeneration: () => {
            throw Object.assign(new Error("the provider connection would not close"), {
              effect: { supersededGenerationStopped: false, supersededGenerationDetached: true },
            });
          },
          startGeneration: () => {},
        }),
    });
    const started = await control.submit({
      requestId: "start-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(
      control.submit({
        requestId: "resume-1",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: checkpoint.checkpointId },
      }),
    ).rejects.toThrow(/would not close/);

    expect(control.stateOf(started.executionId!)).toBe("stopping");
  });

  it("fails a repeated request ID with a different payload", async () => {
    const control = service();
    await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(control.submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "other", whitherRef: "w" },
      }),).rejects.toThrow(ControlError);
  });

  it("rejects a stale expected revision without changing the execution", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "stop", executionId: started.executionId! },
        expectedRevision: 99,
      }),).rejects.toThrow(ControlError);
    expect(control.stateOf(started.executionId!)).toBe("running");
  });

  it("advances the control revision on accepted controls but not on progress", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const before = control.revisionOf(started.executionId!);

    control.recordProgress(started.executionId!, "message_end");

    expect(control.revisionOf(started.executionId!)).toBe(before);
  });

  it("moves a stopped execution to stopping and then stopped", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    expect(control.stateOf(started.executionId!)).toBe("stopping");
    control.settleStop(started.executionId!);
    expect(control.stateOf(started.executionId!)).toBe("stopped");
  });

  it("rejects wake on a terminal execution", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    control.settleExecution(started.executionId!, "completed");

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "wake", executionId: started.executionId!, prompt: "again" },
      }),).rejects.toThrow(ControlError);
  });

  it("requires an explicit resume for a stopped execution rather than an implicit wake", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    control.settleExecution(started.executionId!, "stopped");

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "wake", executionId: started.executionId!, prompt: "again" },
      }),).rejects.toThrow(ControlError);
  });

  it("blocks activation when About Me or Whither is unreadable", async () => {
    const control = new ControlService({
      readInput: (ref) => (ref.includes("about-me") ? "about me" : undefined),
    });

    await expect(control.submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "ohara://material/about-me?revision=1", whitherRef: "ohara://material/whither?revision=1" },
      }),).rejects.toThrow(ControlError);
  });

  it("reports a host loss as interrupted rather than completed", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.recordHostLoss(started.executionId!);

    expect(control.stateOf(started.executionId!)).toBe("interrupted");
  });

  it("reports a failure without a reconciled completion record as failed", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.settleExecution(started.executionId!, "failed");

    expect(control.stateOf(started.executionId!)).toBe("failed");
  });
});

describe("ControlService settlement", () => {
  it("reports an unknown execution instead of silently dropping a settlement", async () => {
    const control = service();

    expect(() => control.settleExecution("absent", "failed")).toThrow(ControlError);
    expect(() => control.settleStop("absent")).toThrow(ControlError);
    expect(() => control.recordHostLoss("absent")).toThrow(ControlError);
    expect(() => control.recordProgress("absent", "message_end")).toThrow(ControlError);
  });

  it("does not leave a stopped execution reported as stopping when settlement is lost", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    control.settleStop(started.executionId!);

    expect(control.stateOf(started.executionId!)).toBe("stopped");
  });
});

describe("ControlService landing points", () => {
  it("rejects wake while an execution is stopping", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    await expect(control.submit({
        requestId: "request-3",
        actor,
        action: { kind: "wake", executionId: started.executionId!, prompt: "again" },
      }),).rejects.toThrow(ControlError);
    expect(control.stateOf(started.executionId!)).toBe("stopping");
  });

  it("invalidates deliveries and cancels owned work before settling a stop", async () => {
    const order: string[] = [];
    const control = service({
      invalidateDeliveries: () => order.push("invalidate"),
      cancelOwnedWork: () => order.push("cancel"),
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    expect(order).toEqual(["invalidate", "cancel"]);
  });

  it("preflights a resume and a fork before changing anything", async () => {
    const preflights: string[] = [];
    const control = service({
      preflightResume: (_executionId, checkpointId) => preflights.push(`resume:${checkpointId}`),
      forkCheckpoint: (_executionId, checkpointId) => {
        preflights.push(`fork:${checkpointId}`);
        return { executionId: "fork-1", direction: "retain_task" as const };
      },
      // A resume refuses when it cannot build a native branch, so the service that
      // handles one has to be able to. This check is about the order of the two
      // preflights, and the branch is the minimum a resume needs to be accepted.
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl" }),
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
    });
    await control.submit({
      requestId: "request-3",
      actor,
      action: { kind: "fork", executionId: started.executionId!, checkpointId: "checkpoint-2", question: "q" },
    });

    expect(preflights).toEqual(["resume:checkpoint-1", "fork:checkpoint-2"]);
  });

  it("does not activate when the preflight rejects", async () => {
    const control = service({
      preflightResume: () => {
        throw new ControlError("rejected_action", "the checkpoint is not resumable");
      },
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const before = control.revisionOf(started.executionId!);

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "c" },
      }),).rejects.toThrow(ControlError);
    expect(control.revisionOf(started.executionId!)).toBe(before);
  });

  it("passes the authenticated principal to input resolution", async () => {
    const seen: string[] = [];
    const control = new ControlService({
      readInput: (_reference, principalId) => {
        seen.push(principalId);
        return "input";
      },
    });

    await control.submit({
      requestId: "request-1",
      actor: { principalId: "user-7" },
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(seen).toEqual(["user-7", "user-7"]);
  });
});

describe("ControlService lifecycle transitions", () => {
  it("reaches waiting from running and returns to running on wake", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.recordWaiting(started.executionId!);
    expect(control.stateOf(started.executionId!)).toBe("waiting");

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "wake", executionId: started.executionId!, prompt: "go on" },
    });
    expect(control.stateOf(started.executionId!)).toBe("running");
  });

  it("does not move a stopping execution to waiting", async () => {
    const control = service();
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    control.recordWaiting(started.executionId!);

    expect(control.stateOf(started.executionId!)).toBe("stopping");
  });

  it("invalidates the superseded generation's deliveries on resume", async () => {
    const invalidated: string[] = [];
    const control = service({
      invalidateDeliveries: (executionId, generation) => invalidated.push(`${executionId}:${generation}`),
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl" }),
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "resume", executionId: started.executionId!, checkpointId: "c" },
    });

    expect(invalidated).toEqual([`${started.executionId}:1`]);
    expect(control.generationOf(started.executionId!)).toBe("2");
  });
});

describe("ControlService durable request log", () => {
  it("returns the recorded outcome after a restart instead of creating a second execution", async () => {
    const entries = new Map<string, { payloadHash: string; resultRef: string; state?: string }>();
    const requests = memoryRequests(entries);
    const first = service({ requests });
    const action = {
      requestId: "request-1",
      actor,
      action: { kind: "start" as const, aboutMeRef: "a", whitherRef: "w" },
    };
    const outcome = await first.submit(action);

    // A fresh service stands in for a restarted host.
    const second = service({ requests });
    const replayed = await second.submit(action);

    expect(replayed).toEqual(outcome);
    expect(second.stateOf(outcome.executionId!)).toBeUndefined();
  });

  it("rejects a replayed request whose payload changed", async () => {
    const entries = new Map<string, { payloadHash: string; resultRef: string; state?: string }>();
    const requests = memoryRequests(entries);
    await service({ requests }).submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(
      service({ requests }).submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "other", whitherRef: "w" },
      }),
    ).rejects.toThrow(ControlError);
  });
});

/**
 * `docs/run-lifecycle.md` §Lifecycle: "Before driving a host-created child or a reconciled
 * retained execution, the host internally registers its authoritative identity, opaque
 * generation, state and revision with the control service… Registration does not prompt,
 * resume or create a task; an existing identity cannot be overwritten through registration."
 *
 * The last clause is why registration is a refusal rather than an upsert: a second
 * registration would replace an identity whose events are already being attributed to it.
 */
describe("registering a host-created execution", () => {
  it("does not start or resume anything", async () => {
    const started: unknown[] = [];
    const control = new ControlService({
      readInput: () => "input",
      startExecution: (request) => started.push(request),
    });

    control.registerHostedExecution({ executionId: "child-1", generation: "g", state: "waiting", revision: 4 });

    // The contract says registration does not prompt, resume or create a task; the state it
    // is given is the state it reports.
    expect(started).toEqual([]);
    expect(control.stateOf("child-1")).toBe("waiting");
    expect(control.revisionOf("child-1")).toBe(4);
  });
});

describe("ControlService durable state", () => {
  it("reports every transition so a restart reads the state that was reached", async () => {
    // `docs/storage.md` §Durability makes the execution's state authoritative: a host that
    // restarts reads the row, not the process it lost. A transition that only moved the
    // in-memory object left the row saying `running`, so a stopped execution came back
    // running in a second process.
    const written: { executionId: string; state: string; revision: number; generation: string }[] = [];
    const control = service({
      persistExecution: (executionId, state, revision, generation) => {
        written.push({ executionId, state, revision, generation });
      },
    });
    control.registerHostedExecution({ executionId: "child-1", generation: "1", state: "running", revision: 1 });

    control.settleExecution("child-1", "completed");

    // Every transition, not only the first: the state and revision that were reached are
    // the ones a restart has to find.
    expect(written).toEqual([{ executionId: "child-1", state: "completed", revision: 2, generation: "1" }]);
    expect(control.stateOf("child-1")).toBe("completed");
  });

  it("reports the new generation a resume moved the execution onto", async () => {
    // The row records which generation the state belongs to; writing the previous one would
    // name a branch the row does not hold.
    const written: { state: string; generation: string }[] = [];
    const control = service({
      persistExecution: (_executionId, state, _revision, generation) => {
        written.push({ state, generation });
      },
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch" }),
    });
    control.registerHostedExecution({ executionId: "child-1", generation: "1", state: "stopped", revision: 1 });

    const outcome = await control.submit({
      requestId: "resume-1",
      actor,
      action: { kind: "resume", executionId: "child-1", checkpointId: "checkpoint-1" },
    });

    expect(outcome.accepted).toBe(true);
    expect(written.at(-1)).toEqual({ state: "running", generation: "2" });
  });
});
