import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProbeStore } from "../../../src/probe/store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

/**
 * `docs/storage.md` lists `probe_reads` — "id PK, actor_id, probe_id,
 * probe_revision, request_id, recorded_at, UNIQUE(actor_id, request_id,
 * probe_id, probe_revision)" — and `docs/views/probe-workspace.md` §Calendar
 * counts the `read` metric as "distinct Probe revisions whose full record was
 * read that day". A full-record read with no actor or request identity cannot be
 * counted once per event, and "recording the same adoption ID twice does not
 * inflate reuse counts" needs the same discipline here.
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-reads-"));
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
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["visa route"],
  sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: [], coverage: [] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

async function rig(now?: () => string) {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  stores.push(store);
  const probes = new ProbeStore({
    authorize: () => true,
    briefMaxCharacters: 200,
    resolveSource: () => true,
    store,
    records: new RecordService(store, new ContentObjectStore(join(directory, "objects"))),
    ...(now === undefined ? {} : { now }),
  });
  return { probes, store };
}

describe("Probe reads", () => {
  it("records one read event with its actor, request and instant", async () => {
    const { probes } = await rig(() => "2026-01-02T00:00:00Z");
    const record = await probes.publish(publication);

    await probes.read({
      actorId: "host-user",
      requestId: "request-1",
      probeId: record.probeId,
      revision: record.revision,
    });

    const reads = probes.readsOf(record.probeId, record.revision);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ actorId: "host-user", requestId: "request-1", recordedAt: "2026-01-02T00:00:00Z" });
  });

  it("counts a repeated read of the same revision once per actor and request", async () => {
    const { probes } = await rig();
    const record = await probes.publish(publication);

    // `docs/storage.md` gives `probe_reads` its UNIQUE constraint for this: the
    // same request re-reading the same revision is one read event, not two.
    await probes.read({ actorId: "host-user", requestId: "request-1", probeId: record.probeId, revision: record.revision });
    await probes.read({ actorId: "host-user", requestId: "request-1", probeId: record.probeId, revision: record.revision });

    expect(probes.readsOf(record.probeId, record.revision)).toHaveLength(1);
  });

  it("records no read for a revision the caller may not read", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const probes = new ProbeStore({
      authorize: () => false,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      store,
      records: new RecordService(store, new ContentObjectStore(join(directory, "objects"))),
    });

    // A denied read is not a read event: recording one would let an unauthorized
    // caller inflate the calendar through the attempt.
    await expect(
      probes.read({ actorId: "host-user", requestId: "request-1", probeId: "probe-1", revision: "1" }),
    ).rejects.toThrow();
    expect(probes.readsOf("probe-1", "1")).toEqual([]);
  });
});
