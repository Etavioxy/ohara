import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProbeStore } from "../../../src/probe/store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

/**
 * `docs/storage.md` §Probe revisions makes the revision row and its tags
 * authoritative metadata, and `docs/storage.md` §Audit log states the general
 * rule: "The log is written in the same transaction as the change it
 * records. A change that commits without its entry, or an entry without its
 * change, is a defect rather than a recoverable state." A publication that
 * mutated the in-memory record before its durable rows existed would expose a
 * revision a restart cannot see, and a failure mid-way would leave the two
 * representations disagreeing.
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-atomic-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["visa route"],
  sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: [], coverage: [] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

describe("Probe publication atomicity", () => {
  it("exposes no revision when its durable write fails", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    // A record service that cannot publish makes the durable half fail. The
    // in-memory revision must not survive that: a reader would otherwise see a
    // revision no restart can reproduce.
    const broken = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      store,
      records: {
        publish: () => Promise.reject(new Error("the object store is unavailable")),
      } as unknown as RecordService,
    });

    await expect(broken.publish(publication)).rejects.toThrow();

    expect(broken.latest("probe-1")).toBeUndefined();
    expect(broken.publishedRevisions()).toEqual([]);
    expect(store.query(`select count(*) as count from probe_revisions`)[0]).toMatchObject({ count: 0 });
  });

  it("reports a retried publication of one request as the same revision", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      store,
      records: new RecordService(store, new ContentObjectStore(join(directory, "objects"))),
    });

    const first = await probes.publish(publication);
    const second = await probes.publish(publication);

    expect(second.probeId).toBe(first.probeId);
    expect(second.revision).toBe(first.revision);
  });
});
