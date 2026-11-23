import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

/**
 * `docs/run-lifecycle.md` §Fork direction on the record: "The direction a Fork was started with is
 * recorded on its execution row, not only in the request that created it", and a row without one
 * "reads as unknown; it is neither a Chat nor a task-keeping Fork".
 *
 * The distinction the application draws — released Fork as conversation, retaining Fork as a task —
 * has no other durable source, so this column is what makes it survive a restart.
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-execution-direction-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const fork = {
  id: "fork-1",
  rootRunId: "run-1",
  role: "fork" as const,
  parentId: "run-1",
  activeGeneration: "1",
  state: "waiting",
  revision: 1,
  startedAt: "2026-01-02T09:00:00.000Z",
};

const source = {
  id: "run-1",
  rootRunId: "run-1",
  role: "main" as const,
  activeGeneration: "1",
  state: "waiting",
  revision: 1,
  startedAt: "2026-01-02T08:00:00.000Z",
};

/**
 * Opens a store whose source Run already exists.
 *
 * A Fork's `parent_id` is a foreign key, so the source row has to be there before the Fork row is
 * written — that relationship is the reason the listing can nest a Fork under its Run at all.
 */
async function storeWithSource(): Promise<ExecutionStore> {
  const store = await ExecutionStore.open(await root());
  store.recordExecution(source);
  return store;
}

describe("the Fork direction on the execution row", () => {
  it("round-trips the direction it was started with", async () => {
    const store = await storeWithSource();
    store.recordExecution({ ...fork, direction: "release_task" });

    expect(store.readExecution("fork-1")?.direction).toBe("release_task");
    await store.close();
  });

  it("reads an unknown direction for a row written without one", async () => {
    // A row from an earlier build has no direction. `undefined` is the honest answer: filling in
    // `retain_task` would present every old Fork as a task-keeping one, and `release_task` would
    // present them all as conversation.
    const store = await storeWithSource();
    store.recordExecution(fork);

    expect(store.readExecution("fork-1")?.direction).toBeUndefined();
    await store.close();
  });

  it("keeps the direction the row was created with when the row is recorded again", async () => {
    // The insert is what establishes a Fork's direction. A later state transition is not a second
    // start, and rewriting the column would let a state update silently turn a conversation into
    // a task.
    const store = await storeWithSource();
    store.recordExecution({ ...fork, direction: "release_task" });
    store.recordExecution({ ...fork, state: "running", revision: 2, direction: "retain_task" });

    expect(store.readExecution("fork-1")?.direction).toBe("release_task");
    await store.close();
  });

  it("carries the direction on the run listing too", async () => {
    // `readRunExecutions` is a second place a row becomes what a client sees. It had its own
    // field-by-field mapping, so a column added to one path and not the other stays invisible to
    // a viewer that lists a run.
    const store = await storeWithSource();
    store.recordExecution({ ...fork, direction: "release_task" });

    expect(store.readRunExecutions("run-1")[0]?.direction).toBe("release_task");
    await store.close();
  });

  it("rejects a direction outside the two the contract names", async () => {
    // `docs/run-lifecycle.md` §Control Interface types the field as `"retain_task" | "release_task"`.
    // A third value stored would be read back by a client that has no way to interpret it.
    // `docs/testing/AGENTS.md`: "A check that expects failure asserts the specific failure: its
    // code, its state, and what did not happen. 'It threw' is not an assertion." So: the CHECK
    // constraint names the column, and the row is not written.
    const store = await storeWithSource();

    expect(() => store.recordExecution({ ...fork, direction: "chat" as never }))
      .toThrow(/CHECK constraint failed: direction/);
    expect(store.readExecution("fork-1")).toBeUndefined();
    await store.close();
  });

  it("adds the column to a store an earlier build created", async () => {
    const dir = await root();
    const built = await ExecutionStore.open(dir);
    await built.close();
    const { DatabaseSync } = await import("node:sqlite");
    const legacy = new DatabaseSync(join(dir, "state.sqlite"));
    legacy.exec("alter table executions drop column direction");
    legacy.close();

    const reopened = await ExecutionStore.open(dir);
    reopened.recordExecution(source);
    reopened.recordExecution({ ...fork, direction: "release_task" });
    expect(reopened.readExecution("fork-1")?.direction).toBe("release_task");
    await reopened.close();
  });
});
