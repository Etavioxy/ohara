import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { UnifiedSearch, type UnifiedSource } from "../../../src/search/unified.js";

/**
 * `docs/views/global-search.md` §Ngram storage: "Use an FTS5 trigram projection
 * for longer candidates and a companion SQLite bigram posting table for
 * two-character candidates ... Single-character queries use a bounded
 * authorized source scan; when the work ceiling is reached the response is
 * partial with a continuation, never a false complete zero." And: "Candidate
 * intersection alone is insufficient: every candidate is verified by literal
 * normalized substring matching against its source revision."
 */

const directories: string[] = [];

// `docs/testing/AGENTS.md` §Fixtures own their resources: a fixture that creates
// a temporary directory removes it on every exit path. The store is closed per
// test; the directory is what this array exists to reclaim.
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sourceOf(kind: string, reference: string, title: string, body: string, recordedAt = "2026-01-01T00:00:00Z"): UnifiedSource {
  return { kind, reference, revision: "1", title, body, recordedAt, authorize: () => true };
}

async function searchWith(sources: UnifiedSource[], workCeiling = 200, pageSize = 20) {
  const dir = mkdtempSync(join(tmpdir(), "ohara-search-"));
  directories.push(dir);
  const store = await ExecutionStore.open(dir);
  const search = new UnifiedSearch({ store, sources: () => sources, workCeiling, pageSize });
  search.reindex(sources);
  return { search, store, dir };
}

describe("UnifiedSearch", () => {
  it("finds a document by a two-character Chinese word through the bigram posting", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", "旅行偏好", "申请人偏好火车出行，因为家庭路线更省。"),
    ]);
    try {
      const result = search.search({ text: "火车" });

      // A Chinese two-character word is not a reason to return an empty result.
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]?.reference).toBe("ohara://memory/doc-1");
      expect(result.completeness).toBe("complete");
    } finally {
      await store.close();
    }
  });

  it("finds a document by a longer substring through the trigram projection", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", "Travel", "the applicant prefers trains over flights"),
    ]);
    try {
      const result = search.search({ text: "prefers trains" });

      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]?.excerpt).toContain("prefers trains");
    } finally {
      await store.close();
    }
  });

  it("verifies every candidate by literal normalized substring", async () => {
    // A trigram hit whose source no longer contains the query is excluded:
    // candidate intersection alone is insufficient.
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", "Travel", "the applicant prefers trains"),
      sourceOf("memory", "ohara://memory/doc-2", "Prefers trains timetable", "the timetable lists departures"),
    ]);
    try {
      const result = search.search({ text: "prefers trains timetable" });

      // doc-1 shares the trigrams but does not contain the whole query.
      expect(result.hits.map((hit) => hit.reference)).toEqual(["ohara://memory/doc-2"]);
    } finally {
      await store.close();
    }
  });

  it("ranks a title match above a body-only match", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/body-only", "Travel notes", "the visa route needs a sponsor"),
      sourceOf("memory", "ohara://memory/title", "The visa route", "other content"),
    ]);
    try {
      const result = search.search({ text: "visa route" });

      expect(result.hits[0]?.reference).toBe("ohara://memory/title");
      expect(result.hits[1]?.reference).toBe("ohara://memory/body-only");
    } finally {
      await store.close();
    }
  });

  it("scans a single-character query with a bounded work ceiling and reports partial", async () => {
    const sources = Array.from({ length: 50 }, (_, index) =>
      sourceOf("memory", `ohara://memory/doc-${index}`, `Doc ${index}`, `the letter 火 appears here ${index}`),
    );
    const { search, store } = await searchWith(sources, 10);
    try {
      const result = search.search({ text: "火" });

      // A single-character query scans authorized sources under a work
      // ceiling: the response is partial with a continuation, never a false
      // complete zero.
      expect(result.hits.length).toBeGreaterThan(0);
      expect(result.completeness).toBe("partial");
      expect(result.nextCursor).toBeDefined();
    } finally {
      await store.close();
    }
  });

  it("does not let an embedded quote become FTS grammar", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", 'Travel "notes"', "the visa route needs a sponsor"),
    ]);
    try {
      // A quote in the query is a literal character to match, not the end of
      // the FTS quoted term: the compiler doubles it before interpolation.
      const result = search.search({ text: '"notes' });

      expect(result.completeness).toBe("complete");
      expect(result.hits.map((hit) => hit.reference)).toEqual(["ohara://memory/doc-1"]);
    } finally {
      await store.close();
    }
  });

  it("counts distinct matched terms once", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", "Travel", "the visa route needs a sponsor"),
    ]);
    try {
      // "visa route" repeated in the terms list is one distinct term: the
      // matched-term count does not inflate with the query's repetition.
      const result = search.search({
        text: "visa route",
        terms: ["visa", "route", "visa", "route"],
      });

      expect(result.hits[0]?.matchedTerms).toBe(2);
    } finally {
      await store.close();
    }
  });

  it("excludes kinds the filter does not select", async () => {
    const { search, store } = await searchWith([
      sourceOf("memory", "ohara://memory/doc-1", "Travel", "the visa route"),
      sourceOf("probe", "ohara://probe/p-1", "Travel probe", "the visa route probe"),
    ]);
    try {
      const result = search.search({ text: "visa route", kinds: ["probe"] });

      expect(result.hits.map((hit) => hit.kind)).toEqual(["probe"]);
    } finally {
      await store.close();
    }
  });
});
