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

/**
 * `docs/storage.md` §Database relations: an unnamed session "is displayed by its start time and
 * first task summary", and `docs/app-experience.md` §Navigation sorts sessions by that start time.
 * Neither can be derived from the identity, so they are storage facts and are checked here.
 */
describe("the execution's start and opening task", () => {
  it("round-trips the start time and the opening task", async () => {
    const store = await ExecutionStore.open(await root());
    store.recordExecution({ ...row, startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Name the parser" });

    const read = store.readExecution("execution-1");
    expect(read?.startedAt).toBe("2026-01-02T09:00:00.000Z");
    expect(read?.firstTaskSummary).toBe("Name the parser");
    await store.close();
  });

  it("keeps the first start time when the same row is recorded again", async () => {
    // `on conflict do update` moves the state and nothing else. A later state transition is not
    // the execution starting, and rewriting the column would move the session in every list that
    // sorts by it — the row would drift toward the top on each update.
    const store = await ExecutionStore.open(await root());
    store.recordExecution({ ...row, startedAt: "2026-01-02T09:00:00.000Z" });
    store.recordExecution({
      ...row, state: "waiting", revision: 2, startedAt: "2026-01-03T10:00:00.000Z",
    });

    const read = store.readExecution("execution-1");
    expect(read?.state).toBe("waiting");
    expect(read?.startedAt).toBe("2026-01-02T09:00:00.000Z");
    await store.close();
  });

  it("reports no start time for a row written without one", async () => {
    // A row from an earlier build has no start time, and `undefined` is the honest answer. An
    // empty string would sort as the epoch, putting an unknown session before every known one.
    const store = await ExecutionStore.open(await root());
    store.recordExecution(row);

    expect(store.readExecution("execution-1")?.startedAt).toBeUndefined();
    expect(store.readExecution("execution-1")?.firstTaskSummary).toBeUndefined();
    await store.close();
  });

  it("carries the start facts on the run listing too", async () => {
    // `readRunExecutions` is a second place a row becomes what a client sees, beside `readExecution`.
    // It had its own field-by-field mapping, and that is exactly the shape where one path is updated
    // and the other is not: the round-trip above would stay green while a viewer listing a run saw
    // rows with no start time.
    const store = await ExecutionStore.open(await root());
    store.recordExecution({ ...row, startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Name the parser" });

    const [listed] = store.readRunExecutions("execution-1");
    expect(listed?.startedAt).toBe("2026-01-02T09:00:00.000Z");
    expect(listed?.firstTaskSummary).toBe("Name the parser");
    await store.close();
  });

  it("adds the columns to a store an earlier build created", async () => {
    // `create table if not exists` leaves an existing table alone, so without the migration every
    // persistent installation would fail to write these fields. The old table is built here by
    // hand, with exactly the columns the earlier schema had.
    const dir = await root();
    const built = await ExecutionStore.open(dir);
    await built.close();
    const { DatabaseSync } = await import("node:sqlite");
    const legacy = new DatabaseSync(join(dir, "state.sqlite"));
    legacy.exec("alter table executions drop column started_at");
    legacy.exec("alter table executions drop column first_task_summary");
    legacy.close();

    const reopened = await ExecutionStore.open(dir);
    reopened.recordExecution({ ...row, startedAt: "2026-01-02T09:00:00.000Z" });
    expect(reopened.readExecution("execution-1")?.startedAt).toBe("2026-01-02T09:00:00.000Z");
    await reopened.close();
  });
});
