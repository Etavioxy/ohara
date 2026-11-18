import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProbeStore } from "../../../src/probe/store.js";
import { RetrievalService } from "../../../src/probe/retrieval.js";
import { ReuseHarness } from "../../../src/probe/reuse.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { LexicalIndex } from "../../../src/storage/lexical-index.js";
import { ragTool } from "../../../src/pi/rag-tool.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";

/**
 * `docs/probe-retrieval.md` §Retrieval interface: "The `rag` tool exposes
 * `search`, `briefs`, `open`, `assess` and `adopt`. `search` returns a query ID,
 * candidate page, opaque cursor and explicit truncation flag. `briefs`/`open`
 * take exact Probe revision pairs. `assess` takes the query ID and the
 * structured assessment below; `adopt` binds that assessment to a produced
 * output."
 */

const directories: string[] = [];

async function rig() {
  const dir = mkdtempSync(join(tmpdir(), "ohara-rag-tool-"));
  directories.push(dir);
  const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
  const record = await probes.publish({
    requestId: "publish-1",
    inquiry: "which visa route admits a family",
    brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
    report: "## Findings\n\nThe family route admits dependants when the sponsor holds a long-stay permit.",
    sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
    applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
    producerExecutionId: "execution-1",
    policyRef: "ohara://policy/probe?revision=1",
  });
  const store = await ExecutionStore.open(dir);
  const index = new LexicalIndex(store);
  index.index({ probeId: record.probeId, revision: record.revision, text: record.report, policyRef: record.policyRef });
  const retrieval = new RetrievalService({ probes, index, authorize: () => true });
  const reuse = new ReuseHarness({ authorize: () => true, probes });
  const context = {
    toolCallId: "call-1",
    signal: undefined,
    scope: { executionId: "execution-1", generation: "1" },
  } as never;
  return {
    store,
    probes,
    retrieval,
    record,
    context,
    tool: ragTool({
      retrievalOf: () => retrieval,
      reuseOf: () => reuse,
      executionOf: (c) => c.scope.executionId,
      recordRead: async (context, pair) => {
        await probes.read({
          actorId: "host-user",
          requestId: `read-${context.toolCallId}`,
          probeId: pair.probeId,
          revision: pair.revision,
        });
      },
    }),
  };
}

function cleanup(store: ExecutionStore): void {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  void store.close();
}

describe("ragTool", () => {
  it("searches and returns a query id with candidates", async () => {
    const { tool, context, record, store } = await rig();
    try {
      const result = await tool.execute(context, {
        operation: "search",
        need: "which visa route admits a family",
        queryTerms: ["visa", "family"],
        matchPolicy: { tolerance: "broad", desiredCandidates: 5 },
        temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
      } as never);

      expect(result.isError).toBeUndefined();
      const page = JSON.parse(result.content) as { queryId: string; candidates: { probeId: string }[]; truncated: boolean };
      expect(page.queryId).toBeDefined();
      expect(page.candidates[0]?.probeId).toBe(record.probeId);
      expect(page.truncated).toBe(false);
    } finally {
      cleanup(store);
    }
  });

  it("opens an exact revision pair", async () => {
    const { tool, context, record, store } = await rig();
    try {
      const result = await tool.execute(context, {
        operation: "open",
        probeId: record.probeId,
        revision: record.revision,
      } as never);

      expect(result.isError).toBeUndefined();
      expect(result.content).toContain("family route");
    } finally {
      cleanup(store);
    }
  });

  it("records the full-record read an open performs", async () => {
    // `docs/probe-retrieval.md` §Adoption records keeps "a search appearance, a
    // full-record read and adoption" distinct, and `docs/views/probe-workspace.md`
    // §Calendar counts reads. An open that read the report without recording the
    // event leaves the calendar unable to count it.
    const { tool, context, probes, store, record } = await rig();

    const result = await tool.execute(context, {
      operation: "open",
      probeId: record.probeId,
      revision: record.revision,
    } as never);

    expect(result.isError).toBeUndefined();
    expect(probes.readsOf(record.probeId, record.revision)).toHaveLength(1);
  });

  it("assesses and adopts through the caller's own execution identity", async () => {
    const { tool, context, record, store } = await rig();
    try {
      const assessed = await tool.execute(context, {
        operation: "assess",
        queryId: "query-1",
        candidates: [{ probeId: record.probeId, revision: record.revision }],
        outcome: "reuse",
        reasons: "the earlier analysis covers this request",
        supportedFindings: ["ohara://report/finding-1?revision=1"],
        unresolvedGaps: [],
      } as never);

      expect(assessed.isError).toBeUndefined();
      const assessment = JSON.parse(assessed.content) as { decisionId: string };
      expect(assessment.decisionId).toBeDefined();

      const adopted = await tool.execute(context, {
        operation: "adopt",
        adoptionId: "adoption-1",
        decisionId: assessment.decisionId,
        probeId: record.probeId,
        revision: record.revision,
        findingRefs: ["ohara://report/finding-1?revision=1"],
        outputRef: "ohara://report/output-1?revision=1",
      } as never);

      expect(adopted.isError).toBeUndefined();
      const adoption = JSON.parse(adopted.content) as { executionId: string };
      // The execution identity is the session's, never a value the model chose.
      expect(adoption.executionId).toBe("execution-1");
    } finally {
      cleanup(store);
    }
  });

  it("refuses an operation the tool does not declare", async () => {
    const { tool, context, store } = await rig();
    try {
      const result = await tool.execute(context, { operation: "rank" } as never);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("does not declare the operation");
    } finally {
      cleanup(store);
    }
  });
});

describe("ragTool tag filter", () => {
  it("forwards the tag filter to the retrieval request", async () => {
    // `docs/probe-retrieval.md` §Retrieval Interface puts `tagFilter` in the
    // request, so the tool that forwards a request must not drop it.
    const { tool, context, probes, retrieval, store } = await rig();
    try {
      await probes.publish({
        requestId: "publish-2",
        inquiry: "how to register a company",
        brief: "Company registration needs a local address.",
        report: "The family route admits a family company that holds a local address.",
        tags: ["companies"],
        sources: [{ sourceRef: "ohara://material/registry?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
        applicability: { premises: [], coverage: [] },
        producerExecutionId: "execution-1",
        policyRef: "ohara://policy/probe?revision=1",
      });
      retrieval.reindex();

      const result = await tool.execute(context, {
        operation: "search",
        need: "registering a company",
        // "family" occurs in both reports, so without the filter both would
        // match: the assertion below isolates what the tag filter did.
        queryTerms: ["family"],
        tagFilter: { tags: ["companies"], mode: "all" },
        matchPolicy: { tolerance: "broad", desiredCandidates: 5 },
      } as never);

      const page = JSON.parse(result.content) as { candidates: { probeId: string; brief: string }[] };
      // The company record is the only one carrying the tag, and its brief names
      // what it is about: the filter selected it rather than passing everything
      // through.
      expect(page.candidates.map((candidate) => candidate.brief)).toEqual(["Company registration needs a local address."]);
    } finally {
      cleanup(store);
    }
  });
});
