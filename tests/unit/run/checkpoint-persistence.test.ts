import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CheckpointService, CheckpointError, type CheckpointServiceOptions } from "../../../src/run/checkpoints.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-checkpoint-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  service: CheckpointService;
  store: ExecutionStore;
  records: RecordService;
}

async function harness(options: Omit<CheckpointServiceOptions, "store" | "payloads"> = {}): Promise<Harness> {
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
  const service = new CheckpointService({
    store,
    records,
    resolveReference: (reference: string) => reference,
    pendingEffectsReconciled: () => true,
    ...options,
  });
  return { service, store, records };
}

const input = {
  kind: "continuation" as const,
  runId: "execution-1",
  generation: "1",
  sessionPositions: [
    {
      executionId: "execution-1",
      sessionId: "session-1",
      observedEntryId: "entry-3",
      resumeEntryId: "entry-2",
      snapshotRef: "ohara://session_entry/session-1/entry-3?revision=1",
    },
  ],
  continuationRef: "ohara://context/continuation-1?revision=1",
  memoryVersionRef: "ohara://memory_revision/memory-1?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
  pendingActionRefs: [],
};

describe("CheckpointService persistence", () => {
  it("records a captured checkpoint so it survives the process", async () => {
    const { service, store } = await harness();

    const captured = service.capture(input);
    await service.publish(captured, () => true);

    expect(store.readCheckpoint(captured.checkpointId)).toMatchObject({
      checkpointId: captured.checkpointId,
      executionId: "execution-1",
      generation: "1",
    });

    await store.close();
  });

  it("rebuilds a checkpoint that an earlier service instance captured", async () => {
    const { service, store, records } = await harness();
    const captured = service.capture(input);
    await service.publish(captured, () => true);

    const reopened = new CheckpointService({ store, records });
    const rebuilt = await reopened.resolveStored(captured.checkpointId, () => true);

    expect(rebuilt.checkpointId).toBe(captured.checkpointId);
    expect(rebuilt.sessionPositions).toEqual(input.sessionPositions);
    expect(rebuilt.resumable).toBe(true);

    await store.close();
  });

  it("reports an unknown checkpoint rather than inventing one", async () => {
    const { service, store } = await harness();

    expect(() => service.resolve("checkpoint-missing", () => true)).toThrow(CheckpointError);
    await expect(service.resolveStored("checkpoint-missing", () => true)).rejects.toThrow(CheckpointError);

    await store.close();
  });

  it("records a non-resumable checkpoint as non-resumable", async () => {
    const { service, store, records } = await harness({
      resolveReference: (reference: string) => (reference.includes("continuation") ? undefined : reference),
    });

    const captured = service.capture(input);
    await service.publish(captured, () => true);

    expect(captured.resumable).toBe(false);

    // A fresh service has no in-memory copy, so this read goes through the store
    // and proves the flag was persisted rather than only held in the map.
    const reopened = new CheckpointService({ store, records });
    expect((await reopened.resolveStored(captured.checkpointId, () => true)).resumable).toBe(false);

    await store.close();
  });
});

describe("CheckpointService resume preflight", () => {
  it("refuses to resume a checkpoint whose references no longer resolve", async () => {
    let resolvable = true;
    const { service, store } = await harness({
      resolveReference: (reference: string) => (resolvable ? reference : undefined),
      constructBranch: () => "/tmp/branch.jsonl",
    });
    const captured = service.capture(input);
    resolvable = false;

    await expect(
      service.resume({
        checkpointId: captured.checkpointId,
        expectedRevision: 1,
        currentRevision: 1,
        authorize: () => true,
        stopGeneration: () => {},
        startGeneration: () => {},
      }),
    ).rejects.toThrow(/not resumable/);

    await store.close();
  });

  it("refuses to resume when a pending effect has no reconciled disposition", async () => {
    let reconciled = true;
    const { service, store } = await harness({
      pendingEffectsReconciled: () => reconciled,
      constructBranch: () => "/tmp/branch.jsonl",
    });
    const captured = service.capture({ ...input, pendingActionRefs: ["ohara://invocation/inv-1?revision=1"] });
    reconciled = false;

    await expect(
      service.resume({
        checkpointId: captured.checkpointId,
        expectedRevision: 1,
        currentRevision: 1,
        authorize: () => true,
        stopGeneration: () => {},
        startGeneration: () => {},
      }),
    ).rejects.toThrow(/not resumable/);

    await store.close();
  });

  it("does not disturb the active generation when preflight fails", async () => {
    const { service, store } = await harness({ constructBranch: () => "/tmp/branch.jsonl" });
    const captured = service.capture(input);
    let stopped = false;

    await expect(
      service.resume({
        checkpointId: captured.checkpointId,
        expectedRevision: 1,
        currentRevision: 2,
        authorize: () => true,
        stopGeneration: () => {
          stopped = true;
        },
        startGeneration: () => {},
      }),
    ).rejects.toThrow(/expected revision/);
    expect(stopped).toBe(false);

    await store.close();
  });
});
