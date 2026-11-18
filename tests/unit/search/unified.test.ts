import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { UnifiedSearch, type SearchObjectKind, type UnifiedSource } from "../../../src/search/unified.js";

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

function sourceWithTags(
  kind: SearchObjectKind,
  reference: string,
  title: string,
  body: string,
  tags: string[],
): UnifiedSource {
  return { ...sourceOf(kind, reference, title, body), tags };
}

function sourceOf(
  kind: SearchObjectKind,
  reference: string,
  title: string,
  body: string,
  recordedAt = "2026-01-01T00:00:00Z",
): UnifiedSource {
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

  it("pages through a longer result set instead of repeating the first page", async () => {
    // `docs/views/global-search.md` §Ordering and snapshots: a cursor is a
    // continuation, so the second page must carry the results the first page
    // left out rather than the same ones again.
    const sources = Array.from({ length: 30 }, (_, index) =>
      sourceOf("memory", `ohara://memory/doc-${index}`, `Doc ${index}`, `the visa route ${index}`),
    );
    const { search, store } = await searchWith(sources, 200, 5);
    try {
      const first = search.search({ text: "visa route" });
      expect(first.hits).toHaveLength(5);
      expect(first.completeness).toBe("partial");
      expect(first.nextCursor).toBeDefined();

      const second = search.search({ text: "visa route", cursor: first.nextCursor });

      // The continuation carries different results: no page repeats a hit the
      // previous page already returned.
      expect(second.hits.length).toBeGreaterThan(0);
      const seen = new Set(first.hits.map((hit) => hit.reference));
      expect(second.hits.every((hit) => !seen.has(hit.reference))).toBe(true);
      // The second page is a page of the same query, not a fresh one.
      expect(second.queryId).toBe(first.queryId);
      expect(second.snapshotRevision).toBe(first.snapshotRevision);
    } finally {
      await store.close();
    }
  });

  it("refuses a cursor whose query or snapshot no longer matches", async () => {
    // A cursor "binds canonical request, host, principal, policy revision and
    // source-index snapshot": reusing one across a different query or after the
    // index moved on would mix revisions into one result set.
    const sources = Array.from({ length: 12 }, (_, index) =>
      sourceOf("memory", `ohara://memory/doc-${index}`, `Doc ${index}`, `the visa route ${index}`),
    );
    const { search, store } = await searchWith(sources, 200, 5);
    try {
      const first = search.search({ text: "visa route" });

      // A different query with the same cursor is a different request.
      expect(() => search.search({ text: "visa", cursor: first.nextCursor })).toThrow(/snapshot|query/i);
      // A reindex moves the snapshot the cursor was bound to. The rebuild keeps
      // the same number of documents and changes only their revisions, so a
      // snapshot derived from a row count alone would not notice.
      search.reindex(sources.map((source) => ({ ...source, revision: `${source.revision}v2` })));
      expect(() => search.search({ text: "visa route", cursor: first.nextCursor })).toThrow(/snapshot|query/i);
    } finally {
      await store.close();
    }
  });

  it("does not report complete when filtered rows hide later matches from the bounded scan", async () => {
    // The single-character scan walks the projection in reference order. The
    // excluded rows sort ahead of the only match, so a window that stops at the
    // ceiling holds nothing the filters admit — and ending the scan there
    // would answer "complete" with no hit while a match sits just past it.
    const sources = [
      ...Array.from({ length: 12 }, (_, index) =>
        sourceOf("probe", `ohara://aaa/excluded-${index}`, `Probe ${index}`, "no match here"),
      ),
      sourceOf("memory", "ohara://zzz/memory-match", "Doc match", "the letter 火 appears here"),
    ];
    const { search, store } = await searchWith(sources, 5, 20);
    try {
      const result = search.search({ text: "火", kinds: ["memory"] });

      expect(result.hits.map((hit) => hit.reference)).toEqual(["ohara://zzz/memory-match"]);
      expect(result.completeness).toBe("complete");
    } finally {
      await store.close();
    }
  });

  it("filters Probe objects by tag keys in all and any mode", async () => {
    // `docs/views/global-search.md` §Ngram storage: "Tags remain structured
    // revision-bound relations ... An `all` filter requires every selected
    // normalized key; `any` requires at least one."
    const sources = [
      sourceWithTags("probe", "ohara://probe/p-1", "Route one", "the visa route", ["visa route", "companies"]),
      sourceWithTags("probe", "ohara://probe/p-2", "Route two", "the visa route", ["visa route"]),
      sourceWithTags("memory", "ohara://memory/doc-1", "Travel", "the visa route", ["visa route"]),
    ];
    const { search, store } = await searchWith(sources, 200, 20);
    try {
      const all = search.search({ text: "visa route", tagKeys: ["visa route", "companies"], tagMode: "all" });
      const any = search.search({ text: "visa route", tagKeys: ["visa route", "companies"], tagMode: "any" });

      expect(all.hits.map((hit) => hit.reference)).toEqual(["ohara://probe/p-1"]);
      expect(any.hits.map((hit) => hit.reference).sort()).toEqual(
        ["ohara://probe/p-1", "ohara://probe/p-2"].sort(),
      );
    } finally {
      await store.close();
    }
  });

  it("explains that a tag filter selects Probe objects rather than silently ignoring other kinds", async () => {
    // "Tag filters select Probe objects; unrelated kinds are excluded with a
    // visible filter explanation rather than silently ignoring tags."
    const sources = [sourceWithTags("memory", "ohara://memory/doc-1", "Travel", "the visa route", ["visa route"])];
    const { search, store } = await searchWith(sources, 200, 20);
    try {
      const result = search.search({ text: "visa route", tagKeys: ["visa route"], tagMode: "all" });

      expect(result.hits).toEqual([]);
      expect(result.filterExplanation).toBeDefined();
    } finally {
      await store.close();
    }
  });

  it("rejects an empty tag key list rather than treating it as no filter", async () => {
    const { search, store } = await searchWith([sourceWithTags("probe", "ohara://probe/p-1", "Route", "text", [])]);
    try {
      expect(() => search.search({ text: "text", tagKeys: [], tagMode: "all" })).toThrow(/tag/i);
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
