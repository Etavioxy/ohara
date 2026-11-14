import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-execution-events-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const row = {
  id: "execution-1",
  rootRunId: "execution-1",
  role: "main" as const,
  activeGeneration: "1",
  state: "running",
  revision: 1,
};

describe("execution fact events", () => {
  it("announces a new execution so a client that never saw the snapshot can add it", async () => {
    const store = await ExecutionStore.open(await root());
    const seen: string[] = [];
    store.onEvent((event) => seen.push(event.kind));

    store.recordExecution(row, { policyRef: "ohara://policy/default?revision=1", recordedAt: "2026-01-02T09:00:00.000Z" });

    expect(seen).toEqual(["execution"]);
    const [event] = store.readEvents("execution-1", () => true);
    expect(event).toMatchObject({ kind: "execution", executionId: "execution-1", generation: "1" });
    await store.close();
  });

  it("announces a state change under a new revision and deduplicates a repeat", async () => {
    const store = await ExecutionStore.open(await root());
    const meta = { policyRef: "ohara://policy/default?revision=1", recordedAt: "2026-01-02T09:00:00.000Z" };
    const seen: number[] = [];
    store.onEvent((_event, seq) => seen.push(seq));

    store.recordExecution(row, meta);
    store.recordExecution({ ...row, state: "waiting", revision: 2 }, meta);
    // The same revision is the same fact; re-announcing it would deliver a
    // duplicate frame for a change the client already applied.
    store.recordExecution({ ...row, state: "waiting", revision: 2 }, meta);

    expect(seen).toHaveLength(2);
    expect(store.readEvents("execution-1", () => true).map((event) => event.sourceKey))
      .toEqual(["execution:execution-1:1", "execution:execution-1:2"]);
    await store.close();
  });

  it("writes the row without announcing when no event metadata is given", async () => {
    const store = await ExecutionStore.open(await root());
    const seen: string[] = [];
    store.onEvent((event) => seen.push(event.kind));

    // Seeding a fixture row is setup, not a change a viewer must be told about.
    store.recordExecution(row);

    expect(seen).toEqual([]);
    expect(store.readExecution("execution-1")?.state).toBe("running");
    await store.close();
  });
});
