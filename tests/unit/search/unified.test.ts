import { createHash } from "node:crypto";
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
      expect(result.hits[0]?.recordRef).toBe("ohara://memory/doc-1");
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
      expect(result.hits.map((hit) => hit.recordRef)).toEqual(["ohara://memory/doc-2"]);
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

      expect(result.hits[0]?.recordRef).toBe("ohara://memory/title");
      expect(result.hits[1]?.recordRef).toBe("ohara://memory/body-only");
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
      // The state names the same fact the completeness does: a bounded scan that
      // stopped at its ceiling, not a window that was read to the end.
      expect(result.state).toBe("partial");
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
      const seen = new Set(first.hits.map((hit) => hit.recordRef));
      expect(second.hits.every((hit) => !seen.has(hit.recordRef))).toBe(true);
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

  it("reports partial rather than a false complete when the scan ceiling lands on filtered rows", async () => {
    // §Ngram storage: the scan is bounded and reports "partial with a
    // continuation, never a false complete zero". A window that holds only
    // excluded rows is not evidence that no match exists, so the response goes
    // partial and the continuation carries the position the scan reached.
    const sources = [
      ...Array.from({ length: 12 }, (_, index) =>
        sourceOf("probe", `ohara://aaa/excluded-${index}`, `Probe ${index}`, "no match here"),
      ),
      sourceOf("memory", "ohara://zzz/memory-match", "Doc match", "the letter 火 appears here"),
    ];
    const { search, store } = await searchWith(sources, 5, 20);
    try {
      const first = search.search({ text: "火", kinds: ["memory"] });

      expect(first.hits).toEqual([]);
      expect(first.completeness).toBe("partial");
      expect(first.nextCursor).toBeDefined();

      // The continuation resumes past the window, and the match is reachable.
      let cursor = first.nextCursor;
      let found = false;
      for (let page = 0; page < 5 && cursor !== undefined; page += 1) {
        const next = search.search({ text: "火", kinds: ["memory"], cursor });
        if (next.hits.length > 0) found = true;
        cursor = next.nextCursor;
      }
      expect(found).toBe(true);
    } finally {
      await store.close();
    }
  });

  it("names the original byte range of the match and the anchor a revision keeps", async () => {
    // `docs/views/global-search.md` §Unified Search: a hit carries
    // `originalByteRanges` and an optional `anchor`, and "the same source revision
    // must yield stable anchors before and after index rebuild". A byte range into
    // the original body is what lets a client highlight without re-deriving the
    // mapping.
    const body = "前提：家庭签证需要担保人持有长期居留许可。";
    const sources = [sourceOf("probe", "ohara://probe/anchor", "Anchor", body)];
    const { search, store } = await searchWith(sources, 200, 20);
    try {
      const hit = search.search({ text: "担保人持有" }).hits[0]!;

      expect(hit.originalByteRanges).toHaveLength(1);
      const range = hit.originalByteRanges![0]!;
      const matched = Buffer.from(body, "utf8").subarray(range.start, range.end).toString("utf8");
      expect(matched).toBe("担保人持有");
      // A stable anchor names this revision's match, not the index's row.
      expect(hit.anchor).toMatch(/ohara:.*probe.*anchor/);
    } finally {
      await store.close();
    }
  });

  it("does not accept a continuation a caller edited into another position", async () => {
    // §Ordering and snapshots: "A cursor binds canonical request, host,
    // principal, policy revision and source-index snapshot ... an old page never
    // silently mixes revisions." A base64 envelope with a recomputable digest is
    // not a binding: anyone can edit the position and recompute the digest.
    const sources = Array.from({ length: 12 }, (_, index) =>
      sourceOf("memory", `ohara://memory/doc-${index}`, `Doc ${index}`, `the visa route ${index}`),
    );
    const { search, store } = await searchWith(sources, 200, 2);
    try {
      const first = search.search({ text: "visa route" });
      const envelope = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString("utf8")) as {
        body: string;
        digest: string;
      };
      const payload = JSON.parse(envelope.body) as Record<string, unknown>;
      payload["offset"] = 0;
      const body = JSON.stringify(payload);
      // The attacker recomputes the digest the same way the search does: an
      // unkeyed hash over a body the attacker controls authenticates nothing.
      const digest = createHash("sha256").update(`ohara-search-cursor\n${body}`).digest("hex").slice(0, 16);
      const forged = Buffer.from(JSON.stringify({ body, digest }), "utf8").toString("base64url");

      // An edited continuation is refused rather than replaying page one.
      expect(() => search.search({ text: "visa route", cursor: forged })).toThrow();
    } finally {
      await store.close();
    }
  });

  it("browses the filtered objects a whitespace-only query asks for", async () => {
    // `docs/views/global-search.md` §Query and result: "Whitespace-only text
    // requests filtered browsing; without text or filters it shows recent
    // authorized objects rather than scanning all bodies."
    const sources = [
      sourceWithTags("probe", "ohara://probe/p-1", "Route one", "the visa route", ["visa route"]),
      sourceWithTags("probe", "ohara://probe/p-2", "Route two", "another route", ["companies"]),
    ];
    const { search, store } = await searchWith(sources, 200, 20);
    try {
      const filtered = search.search({ text: "   ", kinds: ["probe"], tagKeys: ["visa route"], tagMode: "all" });
      const recent = search.search({ text: "" });

      expect(filtered.hits.map((hit) => hit.recordRef)).toEqual(["ohara://probe/p-1"]);
      // Without text or filters the response is the recent authorized objects.
      expect(recent.hits.map((hit) => hit.recordRef).length).toBeGreaterThan(0);
      expect(recent.hits.length).toBeLessThanOrEqual(20);
    } finally {
      await store.close();
    }
  });

  it("ranks a single-character scan before paging, not after", async () => {
    // §Ordering and snapshots ranks "exact normalized title equality, then
    // title-prefix match, ... then body-only match". A page cut from the scan's
    // first matches would carry a body-only hit ahead of a title match found
    // later in the walk.
    const sources = [
      // Three body-only matches sort ahead of the exact title match, so a page
      // cut during the walk would fill before the title match is ever seen.
      sourceOf("memory", "ohara://memory/a", "body only", "the letter 火 appears here"),
      sourceOf("memory", "ohara://memory/b", "body two", "the letter 火 appears here too"),
      sourceOf("memory", "ohara://memory/c", "body three", "the letter 火 appears here as well"),
      sourceOf("memory", "ohara://memory/z", "火", "another body"),
    ];
    const { search, store } = await searchWith(sources, 200, 2);
    try {
      const result = search.search({ text: "火" });

      // The exact title match ranks first even though the walk reaches it last
      // and the page can only carry two hits.
      expect(result.hits[0]?.recordRef).toBe("ohara://memory/z");
      expect(result.hits).toHaveLength(2);
    } finally {
      await store.close();
    }
  });

  it("bounds the rows a single-character scan reads, not only the rows it admits", async () => {
    // §Ngram storage: "Single-character queries use a bounded authorized source
    // scan; when the work ceiling is reached the response is partial with a
    // continuation". A scan that reads every excluded row before reaching the
    // ceiling is not bounded.
    const sources = [
      // These are excluded by the kind filter, so a scan that only spends its
      // ceiling on admitted rows would read all forty before reaching the match.
      ...Array.from({ length: 40 }, (_, index) =>
        sourceOf("probe", `ohara://aaa/excluded-${index}`, `Doc ${index}`, "no match here"),
      ),
      sourceOf("memory", "ohara://zzz/match", "Match", "the letter 火 appears here"),
    ];
    const { search, store } = await searchWith(sources, 4, 20);
    try {
      const result = search.search({ text: "火", kinds: ["memory"] });

      // The scan read at most the ceiling's rows, so it stopped before the
      // forty-first: that is the bound, and it reports a continuation rather
      // than claiming completeness over rows it never read.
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
      expect(result.hits.map((hit) => hit.recordRef)).toEqual(["ohara://memory/doc-1"]);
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

describe("UnifiedSearch result states", () => {
  it("distinguishes no result from a partial scan", async () => {
    // `docs/views/global-search.md` §Observable checks: "Tests distinguish no
    // result, partial scan, unavailable storage and missing permission." A page
    // that read its whole window and found nothing is `complete` and empty.
    const { search, store } = await searchWith([sourceOf("memory", "ohara://memory/doc-1", "Title", "the visa route")]);
    try {
      const none = search.search({ text: "companies" });
      expect(none.completeness).toBe("complete");
      expect(none.hits).toEqual([]);
      expect(none.state).toBe("ok");
    } finally {
      await store.close();
    }
  });

  it("reports unavailable storage rather than an empty complete result", async () => {
    // The source index cannot be read. An empty answer would claim the objects
    // do not exist; the truth is that nothing could be counted.
    const { search, store } = await searchWith([]);
    try {
      const result = search.search({ text: "visa route", storageAvailable: false });
      expect(result.state).toBe("unavailable");
      expect(result.hits).toEqual([]);
      // Not `complete`: a complete empty result says "nothing matched".
      expect(result.completeness).not.toBe("complete");
    } finally {
      await store.close();
    }
  });

  it("excludes a record the caller may not read so the answer matches absence", async () => {
    // `docs/views/global-search.md` §Indexed material: "inaccessible records are
    // excluded." Excluded must be indistinguishable from absent — a state naming
    // the denial would disclose that the record exists, which §Authorized
    // discovery forbids. So this answers exactly as a search over no records.
    const denied = await searchWith([
      { ...sourceOf("memory", "ohara://memory/denied", "Title", "the visa route"), authorize: () => false },
    ]);
    const absent = await searchWith([]);
    try {
      const withDenied = denied.search.search({ text: "visa route" });
      const withNothing = absent.search.search({ text: "visa route" });

      expect(withDenied.hits).toEqual([]);
      // The observable answer is the same one an empty index gives.
      expect(withDenied.state).toBe(withNothing.state);
      expect(withDenied.completeness).toBe(withNothing.completeness);
    } finally {
      await denied.store.close();
      await absent.store.close();
    }
  });
});

describe("UnifiedSearch byte ranges under compatibility expansion", () => {
  it("does not attribute a match inside an expansion to a later grapheme", async () => {
    // `docs/views/global-search.md` §Ngram storage requires NFKC and §Unified
    // Search requires the original byte range. A compatibility character expands
    // under NFKC: `ﬃ` normalizes to `ffi`, so a query matching `fi` starts inside
    // that expansion and its range must still be that one character.
    const body = "the oﬃce holds the visa route";
    const { search, store } = await searchWith([sourceOf("memory", "ohara://memory/ligature", "Ligature", body)]);
    try {
      const hit = search.search({ text: "ffi" }).hits[0];
      expect(hit).toBeDefined();
      const range = hit!.originalByteRanges[0]!;
      const matched = Buffer.from(body, "utf8").subarray(range.start, range.end).toString("utf8");
      // The range covers the character that produced the match, not a later one.
      expect(matched).toContain("ﬃ");
      // And a query matching a substring inside the expansion is still attributed
      // to the same character.
      const inner = search.search({ text: "fi" }).hits[0];
      expect(inner).toBeDefined();
      const innerRange = inner!.originalByteRanges[0]!;
      const innerMatched = Buffer.from(body, "utf8").subarray(innerRange.start, innerRange.end).toString("utf8");
      expect(innerMatched).toContain("ﬃ");
    } finally {
      await store.close();
    }
  });
});

describe("UnifiedSearch anchor stability", () => {
  it("yields the same anchor for the same revision after an index rebuild", async () => {
    // `docs/views/global-search.md` §Observable checks: "The same source revision
    // must yield stable anchors before and after index rebuild."
    const sources = [sourceOf("memory", "ohara://memory/anchor-stable", "Anchor", "the visa route needs a sponsor")];
    const { search, store } = await searchWith(sources);
    try {
      const before = search.search({ text: "visa route" }).hits[0]!;
      // A rebuild replaces every projection row; the anchor must not move.
      search.reindex(sources);
      const after = search.search({ text: "visa route" }).hits[0]!;

      expect(before.anchor).toBeDefined();
      expect(after.anchor).toBe(before.anchor);
      expect(after.originalByteRanges).toEqual(before.originalByteRanges);
    } finally {
      await store.close();
    }
  });
});
