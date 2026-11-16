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
  it("gives the branch constructor the checkpoint's position and publishes what it returns", () => {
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
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
    });

    expect(built).toEqual(["checkpoint-1"]);
    expect(published).toEqual(["2"]);
  });

  it("refuses the resume and leaves the revision alone when no branch can be constructed", () => {
    const control = service({
      preflightResume: () => undefined,
      resumeCheckpoint: () => {
        throw Object.assign(new Error("checkpoint is not resumable"), { code: "checkpoint_unusable" });
      },
    });
    const started = control.submit({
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
      control.submit({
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

  it("does not publish a generation when the caller may not read the checkpoint", () => {
    const published: string[] = [];
    const control = service({
      preflightResume: () => {
        throw new ControlError("rejected_action", "the checkpoint is not readable");
      },
      resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl" }),
      publishGeneration: (_e, generation) => published.push(generation),
    });
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      }),
    ).toThrow(ControlError);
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
  it("hands the Fork's branch and direction to the starter", () => {
    const started: unknown[] = [];
    const control = service({
      forkCheckpoint: () => ({
        executionId: "fork-1",
        direction: "retain_task",
        branchSessionPath: "/tmp/branch.jsonl",
      }),
      startForked: (request) => started.push(request),
    });
    const parent = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.submit({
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

  it("starts an initial fork with no branch, which is a fresh session", () => {
    const started: { branchSessionPath?: string }[] = [];
    const control = service({
      forkCheckpoint: () => ({ executionId: "fork-1", direction: "release_task" }),
      startForked: (request) => started.push(request),
    });
    const parent = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "fork", executionId: parent.executionId!, checkpointId: "c", question: "why?" },
    });

    // "not `createBranchedSession` with a fabricated empty leaf": no branch is the
    // correct answer, and the starter opens a new session from it.
    expect(started[0]?.branchSessionPath).toBeUndefined();
  });

  it("does not start a session when the fork is refused", () => {
    const started: unknown[] = [];
    const control = service({
      forkCheckpoint: () => {
        throw Object.assign(new Error("release_task needs an initial checkpoint"), { code: "release_task_requires_initial_checkpoint" });
      },
      startForked: (request) => started.push(request),
    });
    const parent = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "fork", executionId: parent.executionId!, checkpointId: "c", question: "q", direction: "release_task" },
      }),
    ).toThrow(ControlError);
    // A refused fork that had already opened a session would leave a live session behind
    // an execution the caller was told did not exist.
    expect(started).toEqual([]);
  });
});
