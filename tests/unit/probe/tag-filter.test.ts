import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RetrievalService } from "../../../src/probe/retrieval.js";
import { ProbeStore } from "../../../src/probe/store.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { LexicalIndex } from "../../../src/storage/lexical-index.js";

/**
 * `docs/probe-retrieval.md` §Retrieval Interface: "`tagFilter` narrows
 * candidates by stored tag association before lexical matching; `all` requires
 * every listed tag, `any` requires at least one, and an empty tag list is
 * rejected rather than treated as no filter." §Probe Tags: "Tag filtering is a
 * structured query over stored tag associations, not a text match against the
 * report body ... a tag filter selects records, and the retrieval terms still
 * decide which of them match."
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-tags-"));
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
  report: "The family route admits dependants and a family company.",
  tags: [] as string[],
  sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: [], coverage: [] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

const request = {
  need: "which route admits",
  queryTerms: ["family"],
  matchPolicy: { tolerance: "broad" as const, desiredCandidates: 10 },
  temporalWeight: { basis: "recorded" as const, referenceTime: "2026-01-01T00:00:00Z", influence: "none" as const },
};

async function rig(): Promise<{ probes: ProbeStore; retrieval: RetrievalService; store: ExecutionStore }> {
  const store = await ExecutionStore.open(await root());
  const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
  const retrieval = new RetrievalService({ probes, index: new LexicalIndex(store), authorize: () => true });
  return { probes, retrieval, store };
}

describe("RetrievalService tag filter", () => {
  it("narrows candidates by stored tag association, not by the report body", async () => {
    const { probes, retrieval, store } = await rig();
    try {
      // Both reports contain the word "family"; only one carries the tag.
      const tagged = await probes.publish({ ...publication, tags: ["companies"] });
      await probes.publish({ ...publication, requestId: "publish-2", inquiry: "another inquiry" });
      retrieval.reindex();

      const page = retrieval.search({ ...request, tagFilter: { tags: ["companies"], mode: "all" } });

      expect(page.candidates.map((candidate) => candidate.probeId)).toEqual([tagged.probeId]);
    } finally {
      await store.close();
    }
  });

  it("requires every listed tag in all mode and at least one in any mode", async () => {
    const { probes, retrieval, store } = await rig();
    try {
      const both = await probes.publish({ ...publication, tags: ["visa route", "companies"] });
      const one = await probes.publish({ ...publication, requestId: "publish-2", inquiry: "another inquiry", tags: ["visa route"] });
      retrieval.reindex();

      const all = retrieval.search({ ...request, tagFilter: { tags: ["visa route", "companies"], mode: "all" } });
      const any = retrieval.search({ ...request, tagFilter: { tags: ["visa route", "companies"], mode: "any" } });

      expect(all.candidates.map((candidate) => candidate.probeId)).toEqual([both.probeId]);
      expect(any.candidates.map((candidate) => candidate.probeId).sort()).toEqual([both.probeId, one.probeId].sort());
    } finally {
      await store.close();
    }
  });

  it("rejects an empty tag list rather than treating it as no filter", async () => {
    const { probes, retrieval, store } = await rig();
    try {
      await probes.publish(publication);
      retrieval.reindex();

      expect(() => retrieval.search({ ...request, tagFilter: { tags: [], mode: "all" } })).toThrow(/tag/i);
    } finally {
      await store.close();
    }
  });
});
