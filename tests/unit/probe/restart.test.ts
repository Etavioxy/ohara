import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProbeServices } from "../../../src/probe/services.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

/**
 * `docs/storage.md` §Backup and the phase-4 acceptance criterion: "重启后的另一
 * 进程仍能读到真实 Memory 提交、Probe 修订、Tags 和采用关系" — a published
 * Probe revision and its tags are authoritative records, so they survive the
 * process that published them.
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-restart-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["Family Route", " visa\troute "],
  sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

async function servicesAt(directory: string) {
  const store = await ExecutionStore.open(directory);
  const records = new RecordService(store, new ContentObjectStore(join(directory, "objects")));
  const services = buildProbeServices({ store, durableStore: store, records, authorize: () => true });
  return { store, services };
}

describe("Probe persistence across a restart", () => {
  it("reads a published revision and its tags through a second process's store", async () => {
    const directory = await root();
    const first = await servicesAt(directory);
    let published;
    try {
      published = await first.services.probes.publish(publication);
      await first.services.probes.ready();
    } finally {
      await first.store.close();
    }

    const second = await servicesAt(directory);
    try {
      await second.services.probes.ready();

      const revision = second.services.probes.revision(published.probeId, published.revision);
      expect(revision).toMatchObject({
        inquiry: publication.inquiry,
        brief: publication.brief,
        report: publication.report,
        tags: ["family route", "visa route"],
      });
      expect(second.services.probes.tagsOf(published.probeId, published.revision)).toEqual(["family route", "visa route"]);
    } finally {
      await second.store.close();
    }
  });

  it("retrieves the restarted revision through the retrieval service", async () => {
    const directory = await root();
    const first = await servicesAt(directory);
    let published;
    try {
      published = await first.services.probes.publish(publication);
      await first.services.probes.ready();
    } finally {
      await first.store.close();
    }

    const second = await servicesAt(directory);
    try {
      await second.services.probes.ready();
      second.services.retrieval.reindex();

      const page = second.services.retrieval.search({
        need: "family route",
        queryTerms: ["dependants"],
        matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
        temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
      });

      expect(page.candidates.map((candidate) => candidate.probeId)).toEqual([published.probeId]);
    } finally {
      await second.store.close();
    }
  });
});
