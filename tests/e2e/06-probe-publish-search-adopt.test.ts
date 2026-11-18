/**
 * Scenario 06: publish a Probe, search it, expand it and adopt it.
 *
 * The scenario runs the real store, the real FTS5 index and the real retrieval
 * service against a real SQLite database. It does not go through the host's HTTP
 * surface, because the probe tools are not registered on a session yet; what it
 * exercises is the storage and retrieval path a tool would call.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../src/storage/execution-store.js";
import { LexicalIndex } from "../../src/storage/lexical-index.js";
import { ProbeStore } from "../../src/probe/store.js";
import { RetrievalService } from "../../src/probe/retrieval.js";
import { ReuseHarness } from "../../src/probe/reuse.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-e2e-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  store: ExecutionStore;
  probes: ProbeStore;
  retrieval: RetrievalService;
  reuse: ReuseHarness;
  index: LexicalIndex;
}

async function harness(): Promise<Harness> {
  const dir = await root();
  const store = await ExecutionStore.open(dir);
  const index = new LexicalIndex(store);
  const probes = new ProbeStore({
    authorize: () => true,
    briefMaxCharacters: 200,
    resolveSource: () => true,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  const retrieval = new RetrievalService({
    probes,
    index,
    authorize: () => true,
  });
  const reuse = new ReuseHarness({ authorize: () => true, probes });
  return { store, probes, retrieval, reuse, index };
}

const publication = {
  requestId: "publish-1",
  inquiry: "does the visa route need a sponsor",
  brief: "A sponsor is required for the long-stay route.",
  report: "The long-stay visa requires a sponsor who is resident in the country.",
  sources: [{ sourceRef: "ohara://material/visa?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the applicant is outside the country"], coverage: ["long-stay"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

describe("old set 06: a Probe is published, searched, expanded and adopted", () => {
  it("is not searchable before publication and is after", async () => {
    const { store, probes, retrieval } = await harness();

    const before = retrieval.search({
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    expect(before.candidates).toHaveLength(0);

    await probes.publish(publication);
    retrieval.reindex();

    const after = retrieval.search({
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    expect(after.candidates.length).toBeGreaterThan(0);

    await store.close();
  });

  it("expands the record at the revision the brief named", async () => {
    const { store, probes, retrieval } = await harness();
    const published = await probes.publish(publication);
    retrieval.reindex();

    const page = retrieval.search({
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const candidate = page.candidates[0]!;
    const briefs = retrieval.briefs([{ probeId: candidate.probeId, revision: candidate.revision }]);
    const opened = retrieval.open({ probeId: candidate.probeId, revision: candidate.revision });

    expect(briefs).toHaveLength(1);
    expect(opened.revision).toBe(briefs[0]!.revision);
    expect(opened.revision).toBe(published.revision);

    await store.close();
  });

  it("records an assessment and an adoption, and does not double-count a replay", async () => {
    const { store, probes, retrieval, reuse } = await harness();
    const published = await probes.publish(publication);
    retrieval.reindex();

    const assessment = reuse.assess({
      queryId: "query-1",
      candidates: [{ probeId: published.probeId, revision: published.revision }],
      outcome: "supplement",
      reasons: "the coverage does not include the short-stay route",
      supportedFindings: ["the sponsor requirement"],
      unresolvedGaps: ["the short-stay route"],
    });
    const adoption = reuse.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: assessment.decisionId,
      probeId: published.probeId,
      revision: published.revision,
      findingRefs: ["the sponsor requirement"],
      outputRef: "ohara://report/visa?revision=1",
    });

    expect(adoption.decisionId).toBe(assessment.decisionId);

    // The same adoption ID is the same adoption: a replay does not add a second.
    const replay = reuse.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: assessment.decisionId,
      probeId: published.probeId,
      revision: published.revision,
      findingRefs: ["the sponsor requirement"],
      outputRef: "ohara://report/visa?revision=1",
    });
    expect(replay.adoptionId).toBe(adoption.adoptionId);
    expect(reuse.adoptions()).toHaveLength(1);

    await store.close();
  });

  it("finds a short term through the substring fallback rather than returning nothing", async () => {
    const { store, probes, retrieval } = await harness();
    await probes.publish({ ...publication, report: "A visa needs a sponsor. 签证 requires one." });
    retrieval.reindex();

    // Two code points is below the trigram tokenizer's minimum, so the index
    // falls back to a substring scan.
    const page = retrieval.search({
      need: "签证",
      queryTerms: ["签证"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates.length).toBeGreaterThan(0);

    await store.close();
  });

  it("keeps the Probe identity and the results across an index rebuild", async () => {
    const { store, probes, retrieval, index } = await harness();
    const published = await probes.publish(publication);
    retrieval.reindex();

    const request = {
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict" as const, desiredCandidates: 5 },
      temporalWeight: {
        basis: "recorded" as const,
        referenceTime: "2026-01-01T00:00:00Z",
        influence: "none" as const,
      },
    };
    const before = retrieval.search(request);

    index.drop();
    retrieval.reindex();
    const after = retrieval.search(request);

    expect(after.candidates.map((candidate) => candidate.probeId)).toEqual(
      before.candidates.map((candidate) => candidate.probeId),
    );
    expect(after.candidates[0]?.probeId).toBe(published.probeId);

    await store.close();
  });
});
