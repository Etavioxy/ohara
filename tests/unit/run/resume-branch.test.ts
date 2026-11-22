import { describe, expect, it } from "vitest";
import { ControlError, ControlService } from "../../../src/run/control.js";

const actor = { principalId: "user-1" };

function service(options: Partial<ConstructorParameters<typeof ControlService>[0]> = {}): ControlService {
  return new ControlService({ readInput: () => "input", ...options });
}

/**
 * `docs/run-lifecycle.md` §Checkpoints: resume is not a revision bump. "The host
 * resolves the retained native snapshot and uses its SessionManager's
 * `createBranchedSession(resumeEntryId)`", and a resume that cannot build the branch
 * must not publish an active generation — "session-branch construction failed; no
 * active generation was published".
 *
 * The control service therefore has to run the construction *inside* the action, not
 * after it: a resume that bumps the revision and then discovers there is no branch
 * leaves the execution claiming a generation whose session file does not exist.
 */
describe("resume publishes a generation only after the branch exists", () => {
  it("gives the branch constructor the checkpoint's position and publishes what it returns", async () => {
    const built: string[] = [];
    const published: string[] = [];
    const control = service({
      preflightResume: () => undefined,
      resumeCheckpoint: (_executionId, checkpointId) => {
        built.push(checkpointId);
        return { branchSessionPath: "/tmp/branch.jsonl" };
      },
      publishGeneration: (_executionId, generation) =>
        published.push(generation),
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

    expect(built).toEqual(["checkpoint-1"]);
    expect(published).toEqual(["2"]);
  });

  it("refuses the resume and leaves the revision alone when no branch can be constructed", async () => {
    const control = service({
      preflightResume: () => undefined,
      resumeCheckpoint: () => {
        throw Object.assign(new Error("checkpoint is not resumable"), { code: "checkpoint_unusable" });
      },
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const before = control.revisionOf(started.executionId!);
    const generationBefore = control.generationOf(started.executionId!);

    // A refused resume is `rejected_action`, and nothing about the execution has
    // changed: the caller can still stop it, and a retry after the session is
    // restored is the same resume. The code is asserted, not just the type —
    // `docs/testing/AGENTS.md` §Failure is a result: "A check that expects failure
    // asserts the specific failure: its code, its state, and what did not happen."
    let failure: unknown;
    try {
      await control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ControlError);
    expect((failure as ControlError).code).toBe("rejected_action");
    expect(control.revisionOf(started.executionId!)).toBe(before);
    expect(control.generationOf(started.executionId!)).toBe(generationBefore);
  });

  it("does not publish a generation when the caller may not read the checkpoint", async () => {
    const published: string[] = [];
    const control = service({
      preflightResume: () => {
        throw new ControlError("rejected_action", "the checkpoint is not readable");
      },
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl" }),
      publishGeneration: (_e, generation) => published.push(generation),
    });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      }),).rejects.toThrow(ControlError);
    // The authority check runs before the branch is built, because building one for
    // a caller who may not read the checkpoint is work done on their behalf anyway.
    expect(published).toEqual([]);
  });
});

/**
 * A Fork is accepted as an execution and then has to *run*. `docs/run-lifecycle.md`
 * §Fork: "Each Fork has its own session, control revision and state." Registering a
 * `running` row without opening its session is an execution nothing will ever prompt or
 * settle — the same defect the start path had before `startExecution`.
 */
describe("an accepted fork starts its session", () => {
  it("hands the Fork's branch and direction to the starter", async () => {
    const started: unknown[] = [];
    const control = service({
      forkCheckpoint: () => ({
        executionId: "fork-1",
        direction: "retain_task",
        branchSessionPath: "/tmp/branch.jsonl",
      }),
      startForked: (request) => started.push(request),
    });
    const parent = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "fork", executionId: parent.executionId!, checkpointId: "c", question: "why?" },
    });

    // The branch and the question are what the new session needs; a controller that
    // received only the execution id would have to guess both.
    expect(started).toEqual([{
      executionId: "fork-1",
      question: "why?",
      direction: "retain_task",
      branchSessionPath: "/tmp/branch.jsonl",
    }]);
  });

  it("starts an initial fork with no branch, which is a fresh session", async () => {
    const started: { branchSessionPath?: string }[] = [];
    const control = service({
      forkCheckpoint: () => ({ executionId: "fork-1", direction: "release_task" }),
      startForked: (request) => started.push(request),
    });
    const parent = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "fork", executionId: parent.executionId!, checkpointId: "c", question: "why?" },
    });

    // "not `createBranchedSession` with a fabricated empty leaf": no branch is the
    // correct answer, and the starter opens a new session from it.
    expect(started[0]?.branchSessionPath).toBeUndefined();
  });

  it("does not start a session when the fork is refused", async () => {
    const started: unknown[] = [];
    const control = service({
      forkCheckpoint: () => {
        throw Object.assign(new Error("release_task needs an initial checkpoint"), { code: "release_task_requires_initial_checkpoint" });
      },
      startForked: (request) => started.push(request),
    });
    const parent = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await expect(control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "fork", executionId: parent.executionId!, checkpointId: "c", question: "q", direction: "release_task" },
      }),).rejects.toThrow(ControlError);
    // A refused fork that had already opened a session would leave a live session behind
    // an execution the caller was told did not exist.
    expect(started).toEqual([]);
  });
});

/**
 * `docs/run-lifecycle.md` §Session-branch construction: "The host opens the resulting file
 * with a separate SessionManager, creates an AgentSession with the resolved
 * scope/profile/resources, and installs its observation before activation."
 *
 * A resume that publishes the generation row and opens nothing leaves a `running`
 * execution with no session behind it: nothing prompts it, nothing settles it, and the
 * caller waits on a resume that was accepted. This is the same defect the start path had
 * before `startExecution` existed, one branch over.
 */
describe("an accepted resume starts the new generation", () => {
  it("reports the branch the generation row was written for", async () => {
    const published: { generation: string; branchSessionPath: string }[] = [];
    const control = service({
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl", continuationRef: "ohara://context/run-1?revision=1" }),
      publishGeneration: (_executionId, generation, branch) => {
        published.push({ generation, branchSessionPath: branch.branchSessionPath });
      },
    });
    const parent = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "resume", executionId: parent.executionId!, checkpointId: "checkpoint-1" },
    });

    // The branch reaches the publisher, which is what opens the session: a publisher that
    // received only the number would have nothing to open.
    expect(published).toEqual([{ generation: "2", branchSessionPath: "/tmp/branch.jsonl" }]);
    expect(control.generationOf(parent.executionId!)).toBe("2");
  });

  it("carries the continuation the resumed session has to read", async () => {
    // `docs/run-lifecycle.md` §Checkpoints: the resumed generation is started with "the
    // context manifest and persisted child outcomes as ordinary input". Those facts live in
    // the record the checkpoint's `continuationRef` names, so the reference has to reach the
    // composition root that opens the session. A start that received only the branch would
    // prompt the model with whatever fixed sentence it was given, and the recorded work
    // would never reach it.
    const published: { continuationRef?: string }[] = [];
    const control = service({
      resumeCheckpoint: () => ({
        branchSessionPath: "/tmp/branch.jsonl",
        continuationRef: "ohara://context/run-1?revision=2",
      }),
      publishGeneration: (_executionId, _generation, branch) => {
        published.push({ continuationRef: branch.continuationRef });
      },
    });
    const parent = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "resume", executionId: parent.executionId!, checkpointId: "checkpoint-1" },
    });

    expect(published).toEqual([{ continuationRef: "ohara://context/run-1?revision=2" }]);
  });
});

/**
 * `docs/run-lifecycle.md` §Lifecycle: "`wake` on a running execution queues a follow-up at
 * the next delivery boundary; on a waiting execution it activates work."
 *
 * The action carries a `prompt`, and dropping it made `wake` a state change that delivered
 * nothing: the caller was told the run had been woken and the work never saw the text.
 */
describe("a wake delivers its prompt", () => {
  it("hands the text to the live session and reports that it landed", async () => {
    const delivered: { prompt: string; mode: string }[] = [];
    const control = service({ deliver: (_executionId, prompt, mode) => { delivered.push({ prompt, mode }); return true; } });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    const outcome = await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "wake", executionId: started.executionId!, prompt: "keep going" },
    });

    expect(delivered).toEqual([{ prompt: "keep going", mode: "follow_up" }]);
    expect(outcome.delivered).toBe(true);
  });

  it("reports a wake that found no session rather than claiming delivery", async () => {
    const control = service({ deliver: () => false });
    const started = await control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    const outcome = await control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "wake", executionId: started.executionId!, prompt: "keep going" },
    });

    // The state still moves — the action was accepted — but the answer says the text did
    // not reach a session, so a caller knows to start the next generation.
    expect(outcome.state).toBe("running");
    expect(outcome.delivered).toBe(false);
  });
});
