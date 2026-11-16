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
    const published: { generation: string; sessionId: string }[] = [];
    const control = service({
      preflightResume: () => undefined,
      constructBranch: (_executionId, checkpointId) => {
        built.push(checkpointId);
        return { sessionId: "session-1", branchSessionPath: "/tmp/branch.jsonl" };
      },
      publishGeneration: (executionId, generation, branch) =>
        published.push({ generation, sessionId: branch.sessionId }),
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
    expect(published).toEqual([{ generation: "2", sessionId: "session-1" }]);
  });

  it("refuses the resume and leaves the revision alone when no branch can be constructed", () => {
    const control = service({
      preflightResume: () => undefined,
      constructBranch: () => undefined,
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
    // restored is the same resume.
    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "resume", executionId: started.executionId!, checkpointId: "checkpoint-1" },
      }),
    ).toThrow(ControlError);
    expect(control.revisionOf(started.executionId!)).toBe(before);
    expect(control.generationOf(started.executionId!)).toBe(generationBefore);
  });

  it("does not publish a generation when the caller may not read the checkpoint", () => {
    const published: string[] = [];
    const control = service({
      preflightResume: () => {
        throw new ControlError("rejected_action", "the checkpoint is not readable");
      },
      constructBranch: () => ({ sessionId: "session-1", branchSessionPath: "/tmp/branch.jsonl" }),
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
