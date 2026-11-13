import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-store-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function openStore(): Promise<ExecutionStore> {
  return ExecutionStore.open(await root());
}

describe("ExecutionStore schema", () => {
  it("opens with WAL, foreign keys and full synchronous durability", async () => {
    const store = await openStore();

    expect(store.pragma("journal_mode")).toBe("wal");
    expect(store.pragma("foreign_keys")).toBe(1);
    expect(store.pragma("synchronous")).toBe(2);

    await store.close();
  });

  it("creates the durable tables the contracts name", async () => {
    const store = await openStore();

    const names = store
      .query<{ name: string }>("select name from sqlite_master where type = 'table' order by name")
      .map((row) => row.name);

    for (const table of [
      "executions",
      "execution_generations",
      "requests",
      "records",
      "native_entries",
      "events",
      "checkpoints",
      "invocations",
      "orchestration",
      "goals",
      "memory_links",
      "subscriptions",
      "inbox",
      "probe_revisions",
      "adoptions",
      "presentations",
      "configuration",
      "resources",
      "policies",
      "archives",
    ]) {
      expect(names).toContain(table);
    }

    await store.close();
  });

  it("rejects a second writer while the first holds the lease", async () => {
    const dir = await root();
    const first = await ExecutionStore.open(dir);

    await expect(ExecutionStore.open(dir)).rejects.toThrow(/lease/);

    await first.close();
    const second = await ExecutionStore.open(dir);
    await second.close();
  });
});
