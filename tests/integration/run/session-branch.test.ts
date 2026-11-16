import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxText } from "@earendil-works/pi-ai";
import { CheckpointService } from "../../../src/run/checkpoints.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-branch-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function assistant(text: string) {
  return {
    role: "assistant" as const,
    content: [fauxText(text)],
    api: "openai-completions" as const,
    provider: "ohara-stub",
    model: "stub-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

describe("session-branch construction", () => {
  it("creates a new native session file and leaves the source file on disk", async () => {
    const dir = await root();
    const sessionsDir = join(dir, "sessions");
    const source = SessionManager.create(dir, sessionsDir);
    const firstEntry = source.appendMessage(assistant("first") as never);
    source.appendMessage(assistant("second") as never);
    const sourceFile = source.getSessionFile()!;
    const sourceId = source.getSessionId();
    const sourceBytesBefore = await readFile(sourceFile, "utf8");

    const branchPath = source.createBranchedSession(firstEntry);

    expect(branchPath).toBeDefined();
    expect(branchPath).not.toBe(sourceFile);

    // The source file is not rewritten by branch construction.
    expect(await readFile(sourceFile, "utf8")).toBe(sourceBytesBefore);

    const branch = SessionManager.open(branchPath!);
    expect(branch.getSessionId()).not.toBe(sourceId);
    expect(branch.getEntries().length).toBeGreaterThan(0);
  });

  it("repurposes the source manager, so the host must reopen the source separately", async () => {
    const dir = await root();
    const sessionsDir = join(dir, "sessions");
    const source = SessionManager.create(dir, sessionsDir);
    const firstEntry = source.appendMessage(assistant("first") as never);
    const sourceFile = source.getSessionFile()!;
    const sourceId = source.getSessionId();

    const branchPath = source.createBranchedSession(firstEntry)!;

    // Upstream semantics: the manager instance now addresses the branch.
    expect(source.getSessionFile()).toBe(branchPath);
    expect(source.getSessionId()).not.toBe(sourceId);

    // The source remains resolvable by opening its file again.
    const reopenedSource = SessionManager.open(sourceFile);
    expect(reopenedSource.getSessionId()).toBe(sourceId);
    expect(reopenedSource.getEntries().length).toBeGreaterThan(0);
  });

  it("does not publish an active generation when branch construction fails", async () => {
    const checkpoints = new CheckpointService({
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
      constructBranch: () => undefined,
    });
    const checkpoint = checkpoints.capture({
      kind: "continuation" as const,
      runId: "execution-1",
      generation: "1",
      sessionPositions: [
        {
          executionId: "execution-1",
          sessionId: "session-1",
          observedEntryId: "entry-9",
          resumeEntryId: "entry-8",
          snapshotRef: "ohara://session_entry/session-1/entry-9?revision=1",
        },
      ],
      continuationRef: "ohara://context/c?revision=1",
      memoryVersionRef: "ohara://memory_revision/m?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });
    let started = false;

    expect(() =>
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
    ).toThrow(/construction failed/);
    expect(started).toBe(false);
  });
});

describe("CheckpointService over a real SessionManager", () => {
  it("resumes through createBranchedSession and produces a new native file", async () => {
    const dir = await root();
    const sessionsDir = join(dir, "sessions");
    const source = SessionManager.create(dir, sessionsDir);
    const firstEntry = source.appendMessage(assistant("first") as never);
    source.appendMessage(assistant("second") as never);
    const sourceFile = source.getSessionFile()!;
    const sourceId = source.getSessionId();

    // The adapter the host supplies: session identity to manager, entry to leaf.
    const managers = new Map([[sourceId, source]]);
    const checkpoints = new CheckpointService({
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
      constructBranch: (sessionId, resumeEntryId) => {
        const manager = managers.get(sessionId);
        if (manager === undefined) return undefined;
        return manager.createBranchedSession(resumeEntryId);
      },
    });

    const checkpoint = checkpoints.capture({
      kind: "continuation" as const,
      runId: "execution-1",
      generation: "1",
      sessionPositions: [
        {
          executionId: "execution-1",
          sessionId: sourceId,
          observedEntryId: firstEntry,
          resumeEntryId: firstEntry,
          snapshotRef: `ohara://session_entry/${sourceId}/${firstEntry}?revision=1`,
        },
      ],
      continuationRef: "ohara://context/c?revision=1",
      memoryVersionRef: "ohara://memory_revision/m?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    let startedWith = "";
    const resumed = checkpoints.resume({
      checkpointId: checkpoint.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => {},
      startGeneration: (branchSessionPath) => {
        startedWith = branchSessionPath;
      },
    });

    expect(startedWith).toBe(resumed.branchSessionPath);
    expect(startedWith).not.toBe(sourceFile);
    const branch = SessionManager.open(startedWith);
    expect(branch.getSessionId()).not.toBe(sourceId);
    // The source file is still on disk and still resolvable.
    expect(SessionManager.open(sourceFile).getSessionId()).toBe(sourceId);
  });
});
