import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProbeStore, ProbeError } from "../../../src/probe/store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

const directories: string[] = [];
const stores: ExecutionStore[] = [];

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-probe-store-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((candidate) => candidate.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function store(): ProbeStore {
  return new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
}

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

describe("ProbeStore publication", () => {
  it("publishes a report and its brief as one revision", async () => {
    const probes = store();

    const record = await probes.publish(publication);

    expect(record.probeId).toBeDefined();
    expect(record.revision).toBe("1");
    expect(record.brief).toBe(publication.brief);
  });

  it("rejects a brief that is not one sentence", async () => {
    const probes = store();

    await expect(probes.publish({ ...publication, brief: "First sentence. Second sentence." })).rejects.toThrow(ProbeError);
  });

  it("rejects a brief with a line break or a leading list marker", async () => {
    const probes = store();

    await expect(probes.publish({ ...publication, brief: "line one\nline two." })).rejects.toThrow(ProbeError);
    await expect(probes.publish({ ...publication, brief: "- a list item." })).rejects.toThrow(ProbeError);
  });

  it("rejects a brief containing a colon, semicolon or Markdown link", async () => {
    const probes = store();

    await expect(probes.publish({ ...publication, brief: "It says: this." })).rejects.toThrow(ProbeError);
    await expect(probes.publish({ ...publication, brief: "One; two." })).rejects.toThrow(ProbeError);
    await expect(probes.publish({ ...publication, brief: "See [the page](https://example.com)." })).rejects.toThrow(ProbeError);
  });

  it("rejects a brief longer than the configured maximum rather than truncating it", async () => {
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 10, resolveSource: () => true });

    await expect(probes.publish(publication)).rejects.toThrow(/length/);
  });

  it("rejects an unresolvable source reference", async () => {
    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => false,
    });

    await expect(probes.publish(publication)).rejects.toThrow(/source/);
  });

  it("creates a new revision for a correction rather than changing adopted evidence", async () => {
    const probes = store();
    const first = await probes.publish(publication);

    const second = await probes.publish({ ...publication, requestId: "publish-2", report: "## Corrected\n\nNew finding." });

    expect(second.probeId).toBe(first.probeId);
    expect(second.revision).toBe("2");
    expect(probes.revision(first.probeId, "1")?.report).toContain("family route admits dependants");
  });

  it("keeps missing verification time absent rather than inferring it", async () => {
    const probes = store();

    const record = await probes.publish(publication);

    expect(record.sources[0]?.verifiedAt).toBeUndefined();
    expect(record.recordedAt).toBeDefined();
  });

  it("does not treat an incomplete draft as a retrieval candidate", async () => {
    const probes = store();

    await expect(probes.publish({ ...publication, report: "" })).rejects.toThrow(ProbeError);
  });
});

describe("ProbeStore adoption", async () => {
  const adoption = {
    adoptionId: "adopt-1",
    executionId: "execution-2",
    decisionId: "decision-1",
    probeId: "",
    revision: "1",
    findingRefs: ["ohara://probe/finding-1?revision=1"],
    outputRef: "ohara://report/child?revision=1",
  };

  async function publishedStore(): Promise<{ probes: ProbeStore; probeId: string }> {
    const probes = store();
    const record = await probes.publish(publication);
    return { probes, probeId: record.probeId };
  }

  it("records an adoption with its own identity and time", async () => {
    const { probes, probeId } = await publishedStore();
    let calls = 0;
    const timed = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      now: () => `2026-01-0${++calls}T00:00:00Z`,
    });
    const record = await timed.publish(publication);

    const recorded = timed.adopt({
      adoptionId: "adopt-1",
      executionId: "execution-2",
      decisionId: "decision-1",
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: ["ohara://probe/finding-1?revision=1"],
      outputRef: "ohara://report/child?revision=1",
    });

    // `docs/probe-retrieval.md` §Adoption records: adoption stores executionId,
    // decision ID, (probeId, revision), finding references and the resulting
    // output reference — with its own time, distinct from the publication's.
    expect(recorded).toMatchObject({
      adoptionId: "adopt-1",
      executionId: "execution-2",
      probeId: record.probeId,
      revision: record.revision,
      outputRef: "ohara://report/child?revision=1",
      // The adoption's time is its own: the publication recorded the first
      // instant, the adoption the second.
      recordedAt: "2026-01-02T00:00:00Z",
    });
    expect(probeId).toBeDefined();
  });

  it("refuses an adoption whose candidate does not resolve", async () => {
    const { probes } = await publishedStore();

    expect(() =>
      probes.adopt({ ...adoption, probeId: "ohara://probe/unknown", revision: "9" }),
    ).toThrow(/candidate/);
  });

  it("refuses an adoption whose candidate the adopter may not read", async () => {
    // The authorize callback answers for a publisher by execution id and for a
    // reader by probe id, so a store that admits only the producer refuses the
    // adoption of a record the adopter cannot read.
    const probes = new ProbeStore({
      authorize: (id) => id === "execution-1",
      briefMaxCharacters: 200,
      resolveSource: () => true,
    });
    const record = await probes.publish(publication);

    expect(() => probes.adopt({ ...adoption, probeId: record.probeId, revision: record.revision })).toThrow(
      /candidate/,
    );
  });

  it("records the same adoption ID once, so reuse counts do not inflate", async () => {
    const { probes, probeId } = await publishedStore();

    probes.adopt({ ...adoption, probeId, revision: "1" });
    probes.adopt({ ...adoption, probeId, revision: "1" });

    expect(probes.adoptions()).toHaveLength(1);
  });

  it("lists the adoptions the reuse matrix consumes", async () => {
    const { probes, probeId } = await publishedStore();

    probes.adopt({ ...adoption, probeId, revision: "1" });

    expect(probes.adoptions()).toEqual([
      expect.objectContaining({ probeId, revision: "1", executionId: "execution-2" }),
    ]);
  });

  it("keeps an adoption across a restart through the durable store", async () => {
    // `docs/storage.md` §Backup: adoption records are authoritative metadata
    // and must be backed up — an adoption that vanished on restart would take
    // the reuse matrix's evidence with it.
    const { ExecutionStore } = await import("../../../src/storage/execution-store.js");
    const mkdtemp = await import("node:fs/promises").then((fs) => fs.mkdtemp);
    const rm = await import("node:fs/promises").then((fs) => fs.rm);
    const dir = await mkdtemp(join(tmpdir(), "ohara-probe-adopt-"));
    try {
      const durable = await ExecutionStore.open(dir);
      const probes = new ProbeStore({
        authorize: () => true,
        briefMaxCharacters: 200,
        resolveSource: () => true,
        store: durable,
      });
      const record = await probes.publish(publication);
      probes.adopt({ ...adoption, probeId: record.probeId, revision: record.revision });
      await durable.close();

      const reopened = await ExecutionStore.open(dir);
      try {
        const afterRestart = new ProbeStore({
          authorize: () => true,
          briefMaxCharacters: 200,
          resolveSource: () => true,
          store: reopened,
        });

        expect(afterRestart.adoptions()).toEqual([
          expect.objectContaining({ adoptionId: "adopt-1", probeId: record.probeId }),
        ]);
      } finally {
        await reopened.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("legacy adoption migration", () => {
  it("moves adoptions recorded in the older table into the declared one", async () => {
    // A database written before the declared `adoptions` table was used kept its
    // reuse evidence in `probe_adoptions`. Moving the store onto the declared
    // table must not strand it: `docs/storage.md` makes adoption records
    // authoritative metadata that a backup carries.
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    store.run(
      `create table probe_adoptions (
         adoption_id text primary key,
         execution_id text not null,
         decision_id text not null,
         probe_id text not null,
         revision text not null,
         finding_refs_json text not null,
         output_ref text not null,
         recorded_at text not null
       )`,
    );
    store.run(
      `insert into probe_adoptions values (?, ?, ?, ?, ?, ?, ?, ?)`,
      "legacy-adoption",
      "execution-1",
      "decision-legacy",
      "probe-legacy",
      "1",
      "[]",
      "ohara://report/legacy?revision=1",
      "2026-01-01T00:00:00Z",
    );

    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      store,
      records: new RecordService(store, new ContentObjectStore(join(directory, "objects"))),
    });
    await probes.ready();

    const adoptions = probes.adoptions();
    expect(adoptions).toHaveLength(1);
    expect(adoptions[0]).toMatchObject({
      adoptionId: "legacy-adoption",
      decisionId: "decision-legacy",
      probeId: "probe-legacy",
      outputRef: "ohara://report/legacy?revision=1",
    });
  });
});

describe("Probe publication authority", () => {
  it("refuses a producer that may not publish under the record's policy", async () => {
    // `docs/probe-retrieval.md` §Probe publication requires producer authority.
    // Read authority is a different question: a principal that may read a Probe is
    // not thereby allowed to publish one.
    const probes = new ProbeStore({
      // The reader may read everything; the producer may publish nothing.
      authorize: () => true,
      authorizeProducer: () => false,
      briefMaxCharacters: 200,
      resolveSource: () => true,
    });

    await expect(probes.publish(publication)).rejects.toThrow(/not authorized to publish/i);
    expect(probes.all()).toEqual([]);
  });

  it("refuses a source reference that does not resolve", async () => {
    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: (sourceRef) => sourceRef !== "ohara://material/missing?revision=1",
    });

    await expect(
      probes.publish({
        ...publication,
        sources: [{ sourceRef: "ohara://material/missing?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      }),
    ).rejects.toThrow(/does not resolve/i);
    expect(probes.all()).toEqual([]);
  });
});
