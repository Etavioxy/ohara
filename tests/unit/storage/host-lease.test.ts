/**
 * The host lease is what keeps one writer on a data root.
 *
 * `docs/storage.md` §Durability: a `proper-lockfile` lease acquired before database and
 * session access "prevents a second host". The endpoint record is discovery, not
 * ownership — a record can be deleted, or answer for a process that is gone, while the
 * lease still says something is writing. So this check takes the lease while holding no
 * endpoint record at all: if a start could ignore that, it would become the second
 * writer the contract forbids.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];
const stores: ExecutionStore[] = [];

afterEach(async () => {
  // Fixtures own their resources: the handles are closed before the directories go,
  // because an open handle keeps the database alive past the removal.
  await Promise.all(stores.splice(0).map((store) => store.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
  const directory = mkdtempSync(join(tmpdir(), "ohara-lease-"));
  roots.push(directory);
  return directory;
}

describe("host lease", () => {
  it("refuses a second writer even when no endpoint record exists", async () => {
    const directory = root();
    // The first writer holds the lease and publishes no endpoint: discovery finds
    // nothing, so the lease is the only thing left to decide the question.
    const first = await ExecutionStore.open(directory);
    stores.push(first);

    await expect(ExecutionStore.open(directory)).rejects.toThrow(/host lease is held/);
  });

  it("lets a later writer take the lease once the first released it", async () => {
    const directory = root();
    const first = await ExecutionStore.open(directory);
    await first.close();
    stores.splice(stores.indexOf(first), 1);

    // The same root starts again: a released lease is not a live host.
    const second = await ExecutionStore.open(directory);
    stores.push(second);
    expect(second).toBeDefined();
  });
});
