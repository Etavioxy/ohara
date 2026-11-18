import { describe, expect, it } from "vitest";
import { ProbeStore } from "../../../src/probe/store.js";
import { RetrievalService } from "../../../src/probe/retrieval.js";
import { LexicalIndex } from "../../../src/storage/lexical-index.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function seeded(): Promise<{ probes: ProbeStore; retrieval: RetrievalService; store: ExecutionStore }> {
  const executionStore = await ExecutionStore.open(await root());
  const index = new LexicalIndex(executionStore);
  const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
  const retrieval = new RetrievalService({ probes, index, authorize: () => true });

  await probes.publish({
    requestId: "publish-1",
    inquiry: "which visa route admits a family",
    brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
    report: "The family route admits dependants. The sponsor must hold a long-stay permit.",
    sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
    applicability: { premises: ["long-stay permit"], coverage: ["dependants"] },
    producerExecutionId: "execution-1",
    policyRef: "ohara://policy/probe?revision=1",
  });
  await probes.publish({
    requestId: "publish-2",
    inquiry: "how to register a company",
    brief: "Company registration needs a local address.",
    report: "Company registration needs a local address and a filing fee.",
    sources: [{ sourceRef: "ohara://material/registry?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
    applicability: { premises: [], coverage: ["companies"] },
    producerExecutionId: "execution-1",
    policyRef: "ohara://policy/probe?revision=1",
  });
  retrieval.reindex();

  return { probes, retrieval, store: executionStore };
}

describe("RetrievalService", () => {
  it("finds a published record by a lexical term", async () => {
    const { retrieval, store } = await seeded();

    const page = retrieval.search({
      need: "family visa",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates).toHaveLength(1);
    expect(page.candidates[0]?.fragments.length).toBeGreaterThan(0);
    await store.close();
  });

  it("does not find a record before it is published", async () => {
    const { probes, retrieval, store } = await seeded();
    const before = retrieval.search({
      need: "archived",
      queryTerms: ["archived"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    await probes.publish({
      requestId: "publish-3",
      inquiry: "archived material",
      brief: "Archived material stays resolvable.",
      report: "Archived material stays resolvable through storage.",
      sources: [{ sourceRef: "ohara://material/a?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();
    const after = retrieval.search({
      need: "archived",
      queryTerms: ["archived"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(before.candidates).toHaveLength(0);
    expect(after.candidates).toHaveLength(1);
    await store.close();
  });

  it("rejects an empty term list rather than enumerating everything", async () => {
    const { retrieval, store } = await seeded();

    expect(() =>
      retrieval.search({
        need: "x",
        queryTerms: [],
        matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
        temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
      }),
    ).toThrow(/empty/);
    await store.close();
  });

  it("rejects an empty term inside a non-empty list", async () => {
    const { retrieval, store } = await seeded();

    // An empty term would count as a match for every record and would never
    // advance the fragment scan, so it is refused rather than filtered out.
    expect(() =>
      retrieval.search({
        need: "x",
        queryTerms: ["dependants", ""],
        matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
        temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
      }),
    ).toThrow(/empty term/);
    await store.close();
  });

  it("rejects a non-positive desiredCandidates", async () => {
    const { retrieval, store } = await seeded();

    expect(() =>
      retrieval.search({
        need: "x",
        queryTerms: ["dependants"],
        matchPolicy: { tolerance: "strict", desiredCandidates: 0 },
        temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
      }),
    ).toThrow(/positive/);
    await store.close();
  });

  it("ranks by matched term count, then occurrences, then temporal distance, then identity", async () => {
    const { probes, retrieval, store } = await seeded();
    await probes.publish({
      requestId: "publish-3",
      inquiry: "dependants dependants dependants",
      brief: "Repeated terms rank above a single occurrence.",
      report: "dependants dependants dependants and nothing else",
      sources: [{ sourceRef: "ohara://material/r?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates[0]?.occurrences).toBeGreaterThan(page.candidates[1]?.occurrences ?? 0);
    await store.close();
  });

  it("counts identical normalized terms once", async () => {
    const { retrieval, store } = await seeded();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants", "Dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates[0]?.matchedTerms).toBe(1);
    await store.close();
  });

  it("omits the distance key when temporal influence is none", async () => {
    const { retrieval, store } = await seeded();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates[0]).not.toHaveProperty("temporalDistance");
    await store.close();
  });

  it("sorts a record with no verification time after known dates without removing it", async () => {
    const { probes, retrieval, store } = await seeded();
    await probes.publish({
      requestId: "publish-3",
      inquiry: "verified dependants",
      brief: "A verified source ranks before an unverified one.",
      report: "dependants with a verified source",
      sources: [
        { sourceRef: "ohara://material/v?revision=1", retrievedAt: "2026-01-01T00:00:00Z", verifiedAt: "2026-02-01T00:00:00Z" },
      ],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "verified", referenceTime: "2026-03-01T00:00:00Z", influence: "prefer_near" },
    });

    expect(page.candidates.length).toBeGreaterThanOrEqual(2);
    expect(page.candidates[0]?.verifiedAt).toBeDefined();
    await store.close();
  });

  it("filters unauthorized records before exposing fragments, identifiers or counts", async () => {
    const executionStore = await ExecutionStore.open(await root());
    const index = new LexicalIndex(executionStore);
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
    const retrieval = new RetrievalService({
      probes,
      index,
      authorize: (_probeId, policyRef) => policyRef !== "ohara://policy/restricted?revision=1",
    });
    await probes.publish({
      requestId: "publish-1",
      inquiry: "restricted dependants",
      brief: "A restricted record about dependants.",
      report: "restricted dependants material",
      sources: [{ sourceRef: "ohara://material/r?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/restricted?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates).toHaveLength(0);
    expect(page.total).toBe(0);
    expect(JSON.stringify(page)).not.toContain("restricted");
    await executionStore.close();
  });

  it("deduplicates a probe revision in a brief batch", async () => {
    const { probes, retrieval, store } = await seeded();
    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const candidate = page.candidates[0]!;

    const briefs = retrieval.briefs([
      { probeId: candidate.probeId, revision: candidate.revision },
      { probeId: candidate.probeId, revision: candidate.revision },
    ]);

    expect(briefs).toHaveLength(1);
    expect(probes.revision(candidate.probeId, candidate.revision)?.brief).toBe(briefs[0]?.brief);
    await store.close();
  });

  it("returns the same revision when expanding a record that a brief named", async () => {
    const { retrieval, store } = await seeded();
    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const candidate = page.candidates[0]!;
    const brief = retrieval.briefs([{ probeId: candidate.probeId, revision: candidate.revision }])[0]!;

    const record = retrieval.open({ probeId: brief.probeId, revision: brief.revision });

    expect(record.revision).toBe(brief.revision);
    await store.close();
  });

  it("rechecks authorization on a full read", async () => {
    let allowed = true;
    const executionStore = await ExecutionStore.open(await root());
    const index = new LexicalIndex(executionStore);
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
    const retrieval = new RetrievalService({ probes, index, authorize: () => allowed });
    const record = await probes.publish({
      requestId: "publish-1",
      inquiry: "dependants",
      brief: "A record about dependants.",
      report: "dependants material",
      sources: [{ sourceRef: "ohara://material/r?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });

    allowed = false;

    expect(() => retrieval.open({ probeId: record.probeId, revision: record.revision })).toThrow(/unavailable/);
    await executionStore.close();
  });

  it("falls back to a substring match for a term shorter than three code points", async () => {
    const { probes, retrieval, store } = await seeded();
    await probes.publish({
      requestId: "publish-3",
      inquiry: "签证 要求",
      brief: "签证 要求 需要 材料.",
      report: "签证 要求 需要 材料",
      sources: [{ sourceRef: "ohara://material/cn?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "签证",
      queryTerms: ["签证"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(page.candidates).toHaveLength(1);
    await store.close();
  });

  it("keeps probe identity stable across an index rebuild", async () => {
    const { retrieval, store } = await seeded();
    const before = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    retrieval.reindex();
    const after = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    expect(after.candidates.map((candidate) => candidate.probeId)).toEqual(
      before.candidates.map((candidate) => candidate.probeId),
    );
    await store.close();
  });
});

describe("RetrievalService fragments", () => {
  it("keeps the original byte range of a fragment", async () => {
    const { probes, retrieval, store } = await seeded();
    await probes.publish({
      requestId: "publish-fragment",
      inquiry: "fragment offsets",
      brief: "A fragment starts at the matched term.",
      report: "prefix text then dependants follow",
      sources: [{ sourceRef: "ohara://material/f?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const fragment = page.candidates
      .find((candidate) => candidate.fragments.length > 0)!
      .fragments[0]!;

    // The fragment begins at the matched term, not at the start of the report.
    expect(fragment.text.startsWith("dependants")).toBe(true);
    expect(fragment.offset).toBeGreaterThan(0);
    await store.close();
  });

  it("ends a fragment on a grapheme boundary rather than a byte count", async () => {
    const { probes, retrieval, store } = await seeded();
    // The report is long enough that the fragment budget falls inside the run of
    // multi-byte characters. A fixed byte cut would split one and produce U+FFFD.
    await probes.publish({
      requestId: "publish-grapheme",
      inquiry: "grapheme boundary",
      brief: "A fragment ends on a whole grapheme.",
      report: `dependants ${"签".repeat(60)}`,
      sources: [{ sourceRef: "ohara://material/g?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const fragment = page.candidates.find((candidate) => candidate.fragments.length > 0)!.fragments[0]!;

    expect(fragment.text).not.toContain("\uFFFD");
    await store.close();
  });
});

describe("RetrievalService instants", () => {
  it("rejects an unparsable reference time instead of degrading the ranking", async () => {
    const { retrieval, store } = await seeded();

    expect(() =>
      retrieval.search({
        need: "dependants",
        queryTerms: ["dependants"],
        matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
        temporalWeight: { basis: "recorded", referenceTime: "not-a-date", influence: "prefer_near" },
      }),
    ).toThrow(/reference time/);
    await store.close();
  });
});

describe("RetrievalService fragment offsets", () => {
  it("places the fragment at the match even when the text before it is not ASCII", async () => {
    const { probes, retrieval, store } = await seeded();
    await probes.publish({
      requestId: "publish-multibyte",
      inquiry: "multibyte prefix",
      brief: "A multibyte prefix does not shift the fragment offset.",
      report: "签证要求 dependants follow",
      sources: [{ sourceRef: "ohara://material/m?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    retrieval.reindex();

    const page = retrieval.search({
      need: "dependants",
      queryTerms: ["dependants"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });
    const candidate = page.candidates.find((entry) =>
      entry.brief.startsWith("A multibyte prefix"),
    )!;
    const fragment = candidate.fragments[0]!;
    const report = "签证要求 dependants follow";

    // The byte offset must land on the match, not before the multibyte prefix.
    expect(Buffer.from(report, "utf8").subarray(fragment.offset).toString("utf8").startsWith("dependants")).toBe(
      true,
    );
    await store.close();
  });
});
