import { describe, expect, it } from "vitest";
import { CheckpointError, CheckpointService } from "../../../src/run/checkpoints.js";

const initial = {
  kind: "initial" as const,
  runId: "execution-1",
  generation: "1",
  sessionPositions: [],
  continuationRef: "ohara://context/initial",
  memoryVersionRef: "ohara://memory_revision/current?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
  pendingActionRefs: [],
  initialContextRef: "ohara://context/initial",
};

const resumable = {
  resolveReference: (reference: string) => reference,
  pendingEffectsReconciled: () => true,
  isResumableLeaf: () => true,
  verifyPrefix: () => true,
};

/**
 * `docs/run-lifecycle.md` §Checkpoints: "Before delivering the task's initial input,
 * the host records an `initial` checkpoint with an immutable `initialContextRef`… It
 * has no in-flight calls and may have no native session positions; the host never
 * invents a native leaf for an empty session. It is a root Fork source, not a
 * resumable tool frame, and ordinary resume rejects it as `initial_not_resumable`."
 *
 * The kind is the difference between two checkpoints that otherwise look alike. An
 * `initial` one has no session position at all: a resume that treated it as a normal
 * frame would ask the session manager to branch an entry that does not exist, and a
 * capture that invented one would record a position the session never reached.
 */
describe("initial checkpoints", () => {
  it("captures with no session positions rather than inventing one", async () => {
    const checkpoints = new CheckpointService(resumable);

    const checkpoint = checkpoints.capture(initial);

    // The empty list is the fact: a checkpoint that carried a fabricated leaf would
    // make the host claim a native position the session never had.
    expect(checkpoint.sessionPositions).toEqual([]);
    expect(checkpoint.kind).toBe("initial");
    expect(checkpoint.initialContextRef).toBe("ohara://context/initial");
  });

  it("is not resumable, whatever its references say", async () => {
    const checkpoints = new CheckpointService(resumable);
    const checkpoint = checkpoints.capture(initial);

    // Every reference resolves and no effect is pending, so the ordinary rule would
    // call this resumable. It is not: an initial checkpoint is a fork source.
    expect(checkpoint.resumable).toBe(false);
    expect(checkpoints.isResumable(checkpoint.checkpointId)).toBe(false);
  });

  it("refuses an ordinary resume with initial_not_resumable", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(initial);

    const failure = await (async () => {
      try {
        await checkpoints.resume({
          checkpointId: checkpoint.checkpointId,
          expectedRevision: 1,
          currentRevision: 1,
          authorize: () => true,
          stopGeneration: () => undefined,
          startGeneration: () => undefined,
        });
        return undefined;
      } catch (error) {
        return error as CheckpointError;
      }
    })();

    // The code is named by the contract, so a client can tell "this is a fork source"
    // from "this one is genuinely unusable".
    expect(failure?.code).toBe("initial_not_resumable");
  });

  it("is a fork source, so a fork from it is accepted", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(initial);

    const forked = await checkpoints.fork({ checkpointId: checkpoint.checkpointId, authorize: () => true, question: "why?" });

    expect(forked.role).toBe("fork");
    expect(forked.sourceExecutionId).toBe("execution-1");
  });

  it("records a continuation checkpoint with its session position", async () => {
    const checkpoints = new CheckpointService(resumable);

    const checkpoint = checkpoints.capture({
      kind: "continuation",
      runId: "execution-1",
      generation: "2",
      sessionPositions: [{
        executionId: "execution-1", sessionId: "session-1",
        observedEntryId: "entry-2", resumeEntryId: "entry-2",
        snapshotRef: "ohara://session_entry/session-1/entry-2?revision=1",
      }],
      continuationRef: "ohara://context/run",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    // A continuation checkpoint is the resumable kind: the distinction has to cut
    // both ways or it is only a name.
    expect(checkpoint.kind).toBe("continuation");
    expect(checkpoint.resumable).toBe(true);
  });
});

/**
 * `docs/run-lifecycle.md` §Fork: "`direction` defaults to `retain_task`; explicit
 * `release_task` is allowed only at an initial checkpoint."
 *
 * The restriction is not arbitrary: release omits "the source assignment as an active
 * instruction, source Goal Harness continuation and pending orchestration deliveries",
 * and a continuation checkpoint's whole content is that continuation. Allowing release
 * there would produce a Fork that silently discarded the thing it was forked from.
 */
describe("fork direction", () => {
  it("defaults to retain_task", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(initial);

    const forked = await checkpoints.fork({ checkpointId: checkpoint.checkpointId, authorize: () => true, question: "why?" });

    expect(forked.direction).toBe("retain_task");
  });

  it("releases the source task only from an initial checkpoint", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(initial);

    const released = await checkpoints.fork({
      checkpointId: checkpoint.checkpointId,
      authorize: () => true,
      question: "why?",
      direction: "release_task",
    });

    expect(released.direction).toBe("release_task");
  });

  it("refuses a released fork from a continuation checkpoint", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture({
      kind: "continuation",
      runId: "execution-1",
      generation: "2",
      sessionPositions: [{
        executionId: "execution-1", sessionId: "session-1",
        observedEntryId: "entry-2", resumeEntryId: "entry-2",
        snapshotRef: "ohara://session_entry/session-1/entry-2?revision=1",
      }],
      continuationRef: "ohara://context/run",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    // "explicit `release_task` is allowed only at an initial checkpoint" — so this is a
    // refusal with a code a caller can act on, not a silent downgrade.
    const failure = await (async () => {
      try {
        await checkpoints.fork({ checkpointId: checkpoint.checkpointId, authorize: () => true, question: "q", direction: "release_task" });
        return undefined;
      } catch (error) {
        return error as CheckpointError;
      }
    })();
    expect(failure?.code).toBe("release_task_requires_initial_checkpoint");
  });
});

/**
 * `docs/run-lifecycle.md` §Fork: "Fork creates an independently identified execution
 * without stopping or changing its source. A continuation checkpoint uses the
 * session-branch construction above; an initial checkpoint constructs a fresh Pi
 * session from its validated context manifest, not `createBranchedSession` with a
 * fabricated empty leaf."
 *
 * A Fork that returns an identity and registers a `running` row but never opens a
 * session is a row with nothing behind it: no prompt is delivered, nothing settles, and
 * the caller waits for an execution that will never do anything.
 */
describe("a fork starts the session it names", () => {
  it("reports the branch a continuation fork was constructed from", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture({
      kind: "continuation",
      runId: "execution-1",
      generation: "2",
      sessionPositions: [{
        executionId: "execution-1", sessionId: "session-1",
        observedEntryId: "entry-2", resumeEntryId: "entry-2",
        snapshotRef: "ohara://session_entry/session-1/entry-2?revision=1",
      }],
      continuationRef: "ohara://context/run",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    const forked = await checkpoints.fork({ checkpointId: checkpoint.checkpointId, authorize: () => true, question: "q" });

    // The branch is what the new generation's session is. Returning only an execution id
    // would leave the host unable to open a session on it without constructing a second
    // branch, which is a different conversation.
    expect(forked.branchSessionPath).toBe("/tmp/branch.jsonl");
  });

  it("reports no branch for an initial fork, which starts a fresh session", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(initial);

    const forked = await checkpoints.fork({ checkpointId: checkpoint.checkpointId, authorize: () => true, question: "q" });

    // "not `createBranchedSession` with a fabricated empty leaf": there is nothing to
    // branch from, so the absence is the correct answer and a fresh session is started.
    expect(forked.branchSessionPath).toBeUndefined();
  });
});
