import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { CheckpointService } from "../../../src/run/checkpoints.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { captureCheckpoint } from "../../../src/run/checkpoint-capture.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-capture-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("captureCheckpoint", () => {
  it("records a checkpoint at the session's current leaf", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    store.recordExecution({
      id: "execution-1",
      rootRunId: "execution-1",
      role: "main",
      activeGeneration: "1",
      state: "running",
      revision: 1,
    });
    const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
    const checkpoints = new CheckpointService({
      store,
      records,
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
    });
    const manager = SessionManager.inMemory();
    // A session has no leaf until it has an entry.
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "first entry" }],
      api: "openai-completions",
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
      stopReason: "stop",
      timestamp: Date.now(),
    });

    const captured = await captureCheckpoint({
      checkpoints,
      manager,
      runId: "execution-1",
      generation: "1",
      continuationRef: "ohara://context/continuation-1?revision=1",
      memoryVersionRef: "ohara://memory_revision/memory-1?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
    });

    // The position is the session's own leaf, not a value the caller supplies.
    expect(captured.sessionPositions).toHaveLength(1);
    expect(captured.sessionPositions[0]?.sessionId).toBe(manager.getSessionId());
    expect(store.readCheckpoint(captured.checkpointId)).toBeDefined();

    await store.close();
  });

  it("refuses to capture when the session has no leaf yet", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    store.recordExecution({
      id: "execution-1",
      rootRunId: "execution-1",
      role: "main",
      activeGeneration: "1",
      state: "running",
      revision: 1,
    });
    const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
    const checkpoints = new CheckpointService({
      store,
      records,
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
    });
    const manager = SessionManager.inMemory();

    // An empty session has no entry to resume from, so a checkpoint there would
    // name a position that does not exist.
    await expect(
      captureCheckpoint({
        checkpoints,
        manager,
        runId: "execution-1",
        generation: "1",
        continuationRef: "ohara://context/continuation-1?revision=1",
        memoryVersionRef: "ohara://memory_revision/memory-1?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
      }),
    ).rejects.toThrow(/no entry/);

    await store.close();
  });
});
