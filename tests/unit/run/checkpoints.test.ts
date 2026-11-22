import { describe, expect, it } from "vitest";
import { CheckpointService, CheckpointError } from "../../../src/run/checkpoints.js";

/**
 * The two callbacks a checkpoint needs to be resumable.
 *
 * A host that cannot answer "does this reference resolve" and "are the pending
 * effects settled" cannot claim a checkpoint is resumable, so the tests supply
 * both unless they are testing the absence.
 */
const resumable = {
  resolveReference: (reference: string) => reference,
  pendingEffectsReconciled: () => true,
};

const base = {
  kind: "continuation" as const,
  runId: "execution-1",
  generation: "1",
  sessionPositions: [
    {
      executionId: "execution-1",
      sessionId: "session-1",
      observedEntryId: "entry-9",
      resumeEntryId: "entry-8",
      snapshotRef: "ohara://session_entry/session-1/entry-9?revision=session-1:entry-9",
    },
  ],
  continuationRef: "ohara://context/continuation-1?revision=1",
  memoryVersionRef: "ohara://memory_revision/memory-1?revision=abc123",
  configurationRef: "ohara://configuration/runtime?revision=2",
  pendingActionRefs: [],
};

describe("CheckpointService", () => {
  it("captures a checkpoint with every position and reference", async () => {
    const checkpoints = new CheckpointService();

    const checkpoint = checkpoints.capture(base);

    expect(checkpoint.checkpointId).toBeDefined();
    expect(checkpoint.sessionPositions[0]?.observedEntryId).toBe("entry-9");
    expect(checkpoint.memoryVersionRef).toBe("ohara://memory_revision/memory-1?revision=abc123");
  });

  it("records the observed hook position separately from the resume position", async () => {
    const checkpoints = new CheckpointService();

    const checkpoint = checkpoints.capture(base);

    expect(checkpoint.sessionPositions[0]?.observedEntryId).not.toBe(checkpoint.sessionPositions[0]?.resumeEntryId);
  });

  it("refuses to publish a checkpoint whose native prefix hash does not verify", async () => {
    const checkpoints = new CheckpointService({
      verifyPrefix: () => false,
    });

    expect(() => checkpoints.capture(base)).toThrow(CheckpointError);
  });

  it("refuses a resume position that is a tool call still awaiting its result", async () => {
    const checkpoints = new CheckpointService({
      isResumableLeaf: () => false,
    });

    expect(() => checkpoints.capture(base)).toThrow(/resumable/);
  });

  it("does not make a checkpoint resumable while a reference is unresolved", async () => {
    const checkpoints = new CheckpointService({
      resolveReference: (ref) => (ref.includes("continuation") ? undefined : ref),
    });

    const checkpoint = checkpoints.capture(base);

    expect(checkpoint.resumable).toBe(false);
  });

  it("makes a checkpoint resumable once references resolve and effects are reconciled", async () => {
    const checkpoints = new CheckpointService({
      resolveReference: (ref) => ref,
      pendingEffectsReconciled: () => true,
      isResumableLeaf: () => true,
      verifyPrefix: () => true,
    });

    const checkpoint = checkpoints.capture(base);

    expect(checkpoint.resumable).toBe(true);
  });

  it("does not make a checkpoint resumable while an external effect is unreconciled", async () => {
    const checkpoints = new CheckpointService({
      resolveReference: (ref) => ref,
      isResumableLeaf: () => true,
      verifyPrefix: () => true,
      pendingEffectsReconciled: () => false,
    });

    const checkpoint = checkpoints.capture({ ...base, pendingActionRefs: ["ohara://command_result/cmd-1?revision=1"] });

    expect(checkpoint.resumable).toBe(false);
  });

  it("resolves a checkpoint by identity and rejects an unknown one", async () => {
    const checkpoints = new CheckpointService();
    const checkpoint = checkpoints.capture(base);

    expect(checkpoints.resolve(checkpoint.checkpointId, () => true).checkpointId).toBe(checkpoint.checkpointId);
    expect(() => checkpoints.resolve("absent", () => true)).toThrow(CheckpointError);
  });

  it("preflights authority and revision before disturbing the active generation", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(base);
    const order: string[] = [];

    await checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => {
        order.push("authorize");
        return true;
      },
      stopGeneration: () => { order.push("stop"); },
      startGeneration: () => order.push("start"),
    });

    expect(order).toEqual(["authorize", "stop", "start"]);
  });

  it("stops the superseded generation before it constructs the branch", async () => {
    // `docs/run-lifecycle.md` §Checkpoints: "It then stops that generation and creates a
    // new one." Branch construction *is* creation — `SessionManager.createBranchedSession`
    // produces a new native file and identity — so a stop placed after it would let the
    // source keep writing while the branch snapshots the same prefix.
    const order: string[] = [];
    const checkpoints = new CheckpointService({
      ...resumable,
      constructBranch: () => {
        order.push("construct");
        return "/tmp/branch.jsonl";
      },
    });
    const checkpoint = checkpoints.capture(base);

    await checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => { order.push("stop"); },
      startGeneration: () => order.push("start"),
    });

    expect(order).toEqual(["stop", "construct", "start"]);
  });

  it("reports that the superseded generation was stopped when construction fails", async () => {
    // `docs/run-lifecycle.md` §Checkpoints orders resume as stop-then-create, so a
    // construction failure happens after the stop: "Failed construction does not publish an
    // active generation" says nothing about the source, because it is already stopped. A
    // caller that recorded "nothing happened" would misstate where the execution is.
    let stopped = false;
    const checkpoints = new CheckpointService({
      ...resumable,
      constructBranch: () => {
        throw new Error("the SDK refused the file");
      },
    });
    const checkpoint = checkpoints.capture(base);

    let failure: CheckpointError | undefined;
    try {
      await checkpoints.resume({
        checkpointId: checkpoint.checkpointId,
        expectedRevision: 1,
        currentRevision: 1,
        authorize: () => true,
        stopGeneration: () => {
          stopped = true;
        },
        startGeneration: () => {},
      });
    } catch (error) {
      failure = error as CheckpointError;
    }

    expect(stopped).toBe(true);
    if (failure === undefined) throw new Error("no failure captured");
    if (failure.effect === undefined) throw new Error(`failure without effect: ${failure.message}`);
    expect(failure.effect.supersededGenerationStopped).toBe(true);
  });

  it("refuses the resume when the stop itself fails, publishing no generation", async () => {
    // `docs/run-lifecycle.md:160`: "failures must not partially activate a generation." A
    // stop that threw is exactly that failure: the source was not brought to a standstill,
    // so starting the branch beside it would give one execution two live generations.
    let started = false;
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(base);

    await expect(
      checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => {
      throw new CheckpointError("the session could not be stopped");
      },
      startGeneration: () => {
      started = true;
      },
      }),
    ).rejects.toThrow(/could not be stopped/);
    expect(started).toBe(false);
  });

  it("does not disturb the active generation when the preflight fails", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(base);
    let stopped = false;

    await expect(
      checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 99,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => {
      stopped = true;
      },
      startGeneration: () => {},
      }),
    ).rejects.toThrow(CheckpointError);
    expect(stopped).toBe(false);
  });

  it("revalidates scope against present authority rather than historical configuration", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(base);

    // Denial and absence are reported the same way, so a caller cannot use a resume attempt
    // to learn that a checkpoint it may not read exists.
    await expect(
      checkpoints.resume({
        checkpointId: checkpoint.checkpointId,
        expectedRevision: 1,
        currentRevision: 1,
        authorize: () => false,
        stopGeneration: () => {},
        startGeneration: () => {},
      }),
    ).rejects.toThrow(/unknown checkpoint/);
  });

  it("constructs a fork without stopping or changing the source execution", async () => {
    const constructed: string[] = [];
    const checkpoints = new CheckpointService({
      ...resumable,
      constructBranch: (position) => {
        constructed.push(`${position.sessionId}:${position.resumeEntryId}`);
        return `/tmp/branch-${constructed.length}.jsonl`;
      },
    });
    const checkpoint = checkpoints.capture(base);

    const fork = await checkpoints.fork({
      authorize: () => true,
      checkpointId: checkpoint.checkpointId,
      question: "how would relocation affect my responsibilities?",
    });

    // Fork builds a branch and returns an independent identity; it never asks the
    // source to stop, and it has no parent result slot.
    expect(constructed).toEqual(["session-1:entry-8"]);
    expect(fork.role).toBe("fork");
    expect(fork.sourceExecutionId).toBe("execution-1");
    expect(fork.parentResultSlot).toBeUndefined();
  });

  it("gives each fork an independent identity and control revision", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => "/tmp/branch.jsonl" });
    const checkpoint = checkpoints.capture(base);

    const first = await checkpoints.fork({
      authorize: () => true,
      checkpointId: checkpoint.checkpointId, question: "a" });
    const second = await checkpoints.fork({
      authorize: () => true,
      checkpointId: checkpoint.checkpointId, question: "b" });

    expect(first.executionId).not.toBe(second.executionId);
    expect(first.revision).toBe(1);
    expect(second.revision).toBe(1);
  });

  it("does not publish an active generation when branch construction fails", async () => {
    const checkpoints = new CheckpointService({ ...resumable, constructBranch: () => undefined });
    const checkpoint = checkpoints.capture(base);
    let started = false;

    await expect(
      checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => {},
      startGeneration: () => {
      started = true;
      },
      }),
    ).rejects.toThrow(CheckpointError);
    expect(started).toBe(false);
  });
});
