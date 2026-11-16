import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { CheckpointService } from "../../../src/run/checkpoints.js";
import { captureInitialCheckpoint } from "../../../src/run/checkpoint-capture.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-initial-capture-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/run-lifecycle.md` §Checkpoints: "Before delivering the task's initial input,
 * the host records an `initial` checkpoint with an immutable `initialContextRef` for
 * resolved user/background/resource references. It has no in-flight calls and may
 * have no native session positions."
 *
 * "Before delivering" is the part with a consequence: a checkpoint captured after the
 * first prompt is not an initial one, and a fork taken from it would inherit the
 * model's first turn instead of starting from the task as resolved.
 */
describe("capturing the initial checkpoint", () => {
  it("records it with the resolved input references and no session positions", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
    const checkpoints = new CheckpointService({
      store,
      records,
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
    });

    const captured = await captureInitialCheckpoint({
      checkpoints,
      runId: "execution-1",
      generation: "1",
      initialContextRef: "ohara://context/initial?revision=1",
    });

    expect(captured.kind).toBe("initial");
    // The host "never invents a native leaf for an empty session", so the position
    // list is empty rather than carrying a fabricated entry.
    expect(captured.sessionPositions).toEqual([]);
    expect(captured.resumable).toBe(false);
    // Published, not just captured: a checkpoint that lives only in memory is lost on
    // restart, and a fork after a restart would have nothing to start from.
    expect(store.readCheckpoint(captured.checkpointId)).toBeDefined();
    await store.close();
  });

  it("keeps the initial context reference it was given", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
    const checkpoints = new CheckpointService({
      store, records,
      resolveReference: (reference) => reference,
      pendingEffectsReconciled: () => true,
    });

    const captured = await captureInitialCheckpoint({
      checkpoints,
      runId: "execution-1",
      generation: "1",
      initialContextRef: "ohara://context/initial?revision=7",
    });

    // Immutable and the caller's: the reference names what the task was resolved from,
    // and a host that minted its own would not point at the same context.
    expect(captured.initialContextRef).toBe("ohara://context/initial?revision=7");
    await store.close();
  });
});
