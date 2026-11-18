/**
 * The Unified Search over the host's own objects.
 *
 * `docs/views/global-search.md` §Ngram storage: "Use an FTS5 trigram projection
 * for longer candidates and a companion SQLite bigram posting table for
 * two-character candidates. The posting key is `(gram, documentId, revision)`
 * with an index starting at `gram` ... Single-character queries use a bounded
 * authorized source scan; when the work ceiling is reached the response is
 * partial with a continuation, never a false complete zero." And: "Candidate
 * intersection alone is insufficient: every candidate is verified by literal
 * normalized substring matching against its source revision."
 *
 * Normalization "segments source graphemes, applies NFKC and lowercase, and
 * retains each normalized segment's original UTF-8 byte range. Ngrams are
 * generated from normalized Unicode scalar characters, not bytes."
 *
 * The projections are rebuildable and not a second publication store: a
 * reindex replaces them wholesale from the sources the host supplies.
 */

import { randomUUID } from "node:crypto";
import type { ExecutionStore } from "../storage/execution-store.js";

export interface UnifiedSource {
  kind: string;
  reference: string;
  revision: string;
  title: string;
  body: string;
  recordedAt: string;
  authorize(): boolean;
}

export interface UnifiedHit {
  kind: string;
  reference: string;
  revision: string;
  title: string;
  excerpt: string;
  matchedTerms: number;
  occurrences: number;
  recordedAt: string;
}

export interface UnifiedResult {
  queryId: string;
  snapshotRevision: string;
  hits: UnifiedHit[];
  nextCursor?: string;
  completeness: "complete" | "partial";
}

export interface UnifiedSearchOptions {
  store: ExecutionStore;
  /** The work ceiling a single-character scan may spend before going partial. */
  workCeiling: number;
  /** The page size every search is bounded by; the contract bounds it by configuration. */
  pageSize: number;
  /** The sources the projections are rebuilt from; supplied by the host. */
  sources(): UnifiedSource[];
}

interface NormalizedDocument {
  kind: string;
  reference: string;
  revision: string;
  title: string;
  normalizedTitle: string;
  normalizedBody: string;
  body: string;
  recordedAt: string;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The times a term's normalized form occurs in the normalized haystack. */
function countOccurrences(haystack: string, term: string): number {
  if (term.length === 0) return 0;
  let count = 0;
  let position = haystack.indexOf(term);
  while (position >= 0) {
    count += 1;
    position = haystack.indexOf(term, position + term.length);
  }
  return count;
}

/** NFKC + lowercase, applied per grapheme so the mapping stays segment-aligned. */
function normalize(text: string): string {
  return [...segmenter.segment(text)]
    .map((segment) => segment.segment.normalize("NFKC").toLowerCase())
    .join("");
}

function gramsOf(normalized: string, size: number): string[] {
  const characters = [...normalized];
  if (characters.length < size) return [];
  const grams: string[] = [];
  for (let index = 0; index + size <= characters.length; index += 1) {
    grams.push(characters.slice(index, index + size).join(""));
  }
  return grams;
}

export class UnifiedSearch {
  readonly #options: UnifiedSearchOptions;
  readonly #documents = new Map<string, NormalizedDocument>();
  /** The date range the current query filters by; the admits helper reads it. */
  #dates: { from?: string; until?: string } | undefined;

  constructor(options: UnifiedSearchOptions) {
    this.#options = options;
    const store = options.store;
    store.run(
      `create virtual table if not exists search_trigram using fts5(
         reference unindexed, revision unindexed, kind unindexed,
         normalized_title, normalized_body,
         tokenize='trigram case_sensitive 1'
       )`,
    );
    store.run(
      `create table if not exists search_bigram (
         gram text not null,
         reference text not null,
         revision text not null
       )`,
    );
    store.run(`create index if not exists search_bigram_gram on search_bigram(gram, reference, revision)`);
    store.run(
      `create table if not exists search_documents (
         reference text primary key,
         revision text not null,
         kind text not null,
         title text not null,
         normalized_title text not null,
         normalized_body text not null,
         body text not null,
         recorded_at text not null
       )`,
    );
  }

  /**
   * Rebuilds the projections from the sources the host supplies.
   *
   * The projections are rebuildable and not a second publication store, so the
   * rebuild replaces them wholesale: superseded rows are removed and the new
   * ones published in one transaction.
   */
  reindex(sources?: UnifiedSource[]): void {
    const authorized = (sources ?? this.#options.sources()).filter((source) => source.authorize());
    this.#options.store.transaction(() => {
      this.#options.store.run(`delete from search_trigram`);
      this.#options.store.run(`delete from search_bigram`);
      this.#options.store.run(`delete from search_documents`);
      for (const source of authorized) {
        const normalizedTitle = normalize(source.title);
        const normalizedBody = normalize(source.body);
        this.#options.store.run(
          `insert into search_documents (reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at)
           values (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            source.reference,
            source.revision,
            source.kind,
            source.title,
            normalizedTitle,
            normalizedBody,
            source.body,
            source.recordedAt,
          ],
        );
        this.#options.store.run(
          `insert into search_trigram (reference, revision, kind, normalized_title, normalized_body)
           values (?, ?, ?, ?, ?)`,
          [source.reference, source.revision, source.kind, normalizedTitle, normalizedBody],
        );
        for (const gram of new Set([...gramsOf(normalizedTitle, 2), ...gramsOf(normalizedBody, 2)])) {
          this.#options.store.run(`insert into search_bigram (gram, reference, revision) values (?, ?, ?)`, [
            gram,
            source.reference,
            source.revision,
          ]);
        }
      }
    });
    this.#documents.clear();
  }

  /**
   * Searches the projections and verifies every candidate literally.
   *
   * A query of three or more characters goes through the trigram projection, a
   * two-character query through the bigram posting, and a single-character
   * query through a bounded authorized scan that reports partial with a
   * continuation when the ceiling is reached.
   */
  search(input: {
    text: string;
    terms?: string[];
    kinds?: string[];
    recordedFrom?: string;
    recordedUntil?: string;
    cursor?: string;
  }): UnifiedResult {
    const queryId = randomUUID();
    const snapshotRevision = this.#snapshotRevision();
    const normalizedQuery = normalize(input.text);
    const characters = [...normalizedQuery];
    const kinds = input.kinds;
    // `docs/views/global-search.md`: "Revocation invalidates results, snippets,
    // facets and cached pages." The authorized set is re-evaluated at query
    // time — not at index time — so a permission revoked after indexing leaves
    // the results with the revocation applied.
    const authorized = this.#authorizedReferences();
    this.#dates = {
      ...(input.recordedFrom === undefined ? {} : { from: input.recordedFrom }),
      ...(input.recordedUntil === undefined ? {} : { until: input.recordedUntil }),
    };

    const terms = (input.terms ?? input.text.split(/\s+/)).map((term) => normalize(term)).filter((term) => term.length > 0);

    if (characters.length >= 3) {
      const hits = this.#projectedSearch(normalizedQuery, kinds, authorized, terms);
      return this.#paged(queryId, snapshotRevision, hits);
    }
    if (characters.length === 2) {
      const hits = this.#bigramSearch(normalizedQuery, kinds, authorized, terms);
      return this.#paged(queryId, snapshotRevision, hits);
    }
    if (characters.length === 1) {
      return this.#boundedScan(normalizedQuery[0]!, kinds, authorized, input.cursor, terms);
    }
    // Whitespace-only text requests filtered browsing, not a body scan.
    return { queryId, snapshotRevision, hits: [], completeness: "complete" };
  }

  /**
   * The references the sources' current authorization admits.
   *
   * Evaluated per query against the sources the host supplies, so a permission
   * revoked after indexing is applied here rather than only at the next
   * reindex.
   */
  #authorizedReferences(): Set<string> {
    return new Set(
      this.#options
        .sources()
        .filter((source) => source.authorize())
        .map((source) => source.reference),
    );
  }

  /** Bounds every search to the configured page size, with a continuation. */
  #paged(queryId: string, snapshotRevision: string, hits: UnifiedHit[]): UnifiedResult {
    if (hits.length <= this.#options.pageSize) {
      return { queryId, snapshotRevision, hits, completeness: "complete" };
    }
    return {
      queryId,
      snapshotRevision,
      hits: hits.slice(0, this.#options.pageSize),
      nextCursor: String(this.#options.pageSize),
      completeness: "partial",
    };
  }

  #snapshotRevision(): string {
    const row = this.#options.store
      .query<{ count: number }>(`select count(*) as count from search_documents`)
      .at(0);
    return `index-${row?.count ?? 0}`;
  }

  #admits(
    kind: string,
    kinds: string[] | undefined,
    recordedAt: string,
    dates: { from?: string; until?: string } | undefined,
  ): boolean {
    // `docs/views/global-search.md`: date filters use the object's recorded
    // timestamp and half-open `[from, until)` instants.
    if (kinds !== undefined && !kinds.includes(kind)) return false;
    if (dates?.from !== undefined && recordedAt < dates.from) return false;
    if (dates?.until !== undefined && recordedAt >= dates.until) return false;
    return true;
  }

  #projectedSearch(normalizedQuery: string, kinds: string[] | undefined, authorized: Set<string>, terms: string[]): UnifiedHit[] {
    // The query compiler emits a bound, quoted candidate term: an embedded
    // double quote is doubled, so user quotes, punctuation, `%` and `_` cannot
    // become FTS grammar (`docs/views/global-search.md` §Ngram storage).
    const quoted = normalizedQuery.replace(/"/g, '""');
    const candidates = this.#options.store
      .query<{ reference: string }>(`select reference from search_trigram where search_trigram match ?`, `"${quoted}"`)
      .map((row) => row.reference)
      .filter((reference) => authorized.has(reference));
    return this.#verifyAndRank(candidates, normalizedQuery, kinds, terms);
  }

  #bigramSearch(normalizedQuery: string, kinds: string[] | undefined, authorized: Set<string>, terms: string[]): UnifiedHit[] {
    const candidates = this.#options.store
      .query<{ reference: string }>(`select reference from search_bigram where gram = ?`, normalizedQuery)
      .map((row) => row.reference)
      .filter((reference) => authorized.has(reference));
    return this.#verifyAndRank(candidates, normalizedQuery, kinds, terms);
  }

  /**
   * Verifies candidates by literal normalized substring against the indexed
   * source revision, then ranks them.
   */
  #verifyAndRank(candidates: string[], normalizedQuery: string, kinds: string[] | undefined, terms: string[]): UnifiedHit[] {
    const hits: UnifiedHit[] = [];
    const seen = new Set<string>();
    for (const reference of candidates) {
      if (seen.has(reference)) continue;
      seen.add(reference);
      const document = this.#documentOf(reference);
      if (document === undefined || !this.#admits(document.kind, kinds, document.recordedAt, this.#dates)) continue;
      const inTitle = document.normalizedTitle.includes(normalizedQuery);
      const inBody = document.normalizedBody.includes(normalizedQuery);
      if (!inTitle && !inBody) continue;
      hits.push(this.#hitOf(document, normalizedQuery, inTitle, terms));
    }
    return this.#rank(hits, normalizedQuery);
  }

  #documentOf(reference: string): NormalizedDocument | undefined {
    const cached = this.#documents.get(reference);
    if (cached !== undefined) return cached;
    const row = this.#options.store
      .query(
        `select reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at
         from search_documents where reference = ?`,
        reference,
      )
      .at(0) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return this.#documentOfRow(row);
  }

  #documentOfRow(row: Record<string, unknown>): NormalizedDocument {
    const document: NormalizedDocument = {
      kind: String(row["kind"]),
      reference: String(row["reference"]),
      revision: String(row["revision"]),
      title: String(row["title"]),
      normalizedTitle: String(row["normalized_title"]),
      normalizedBody: String(row["normalized_body"]),
      body: String(row["body"]),
      recordedAt: String(row["recorded_at"]),
    };
    this.#documents.set(document.reference, document);
    return document;
  }

  #hitOf(document: NormalizedDocument, normalizedQuery: string, inTitle: boolean, terms: string[]): UnifiedHit {
    // The excerpt expands to whole original graphemes rather than slicing
    // encoded bytes: the match position is found in the normalized text and
    // mapped back through the segment alignment.
    const haystack = inTitle ? document.normalizedTitle : document.normalizedBody;
    const original = inTitle ? document.title : document.body;
    const position = haystack.indexOf(normalizedQuery);
    const excerpt =
      position < 0
        ? original.slice(0, 80)
        : this.#excerptAround(original, haystack, position, normalizedQuery.length);
    return {
      kind: document.kind,
      reference: document.reference,
      revision: document.revision,
      title: document.title,
      excerpt,
      // `docs/views/global-search.md` §Ordering and snapshots: "within each
      // category use distinct matched terms, occurrence count, recorded time
      // descending and stable kind/reference identity."
      // "distinct matched terms": a term repeated in the query counts once.
      matchedTerms: [...new Set(terms)].filter((term) => haystack.includes(term) || normalizedQuery.includes(term)).length || 1,
      occurrences: terms.reduce(
        (total, term) => total + countOccurrences(haystack, term) + countOccurrences(inTitle ? document.normalizedBody : document.normalizedTitle, term),
        0,
      ),
      recordedAt: document.recordedAt,
    };
  }

  /**
   * The excerpt around a normalized match, expanded to whole original
   * graphemes.
   *
   * The normalized text is one character per original grapheme, so the
   * normalized match's start and length map back by counting graphemes from the
   * start of the original text.
   */
  #excerptAround(original: string, normalized: string, position: number, length: number): string {
    let normalizedIndex = 0;
    let startByte = -1;
    let endByte = -1;
    let cursor = 0;
    for (const segment of segmenter.segment(original)) {
      const normalizedSegment = segment.segment.normalize("NFKC").toLowerCase();
      if (normalizedIndex < position) {
        normalizedIndex += [...normalizedSegment].length;
        cursor += segment.segment.length;
        continue;
      }
      if (startByte < 0) startByte = cursor;
      if (normalizedIndex >= position + length) break;
      normalizedIndex += [...normalizedSegment].length;
      cursor += segment.segment.length;
      endByte = cursor;
    }
    if (startByte < 0) return original.slice(0, 80);
    const from = Math.max(0, startByte - 20);
    const to = Math.min(original.length, endByte + 40);
    return `${from > 0 ? "…" : ""}${original.slice(from, to)}${to < original.length ? "…" : ""}`;
  }

  #boundedScan(
    character: string,
    kinds: string[] | undefined,
    authorized: Set<string>,
    cursor: string | undefined,
    terms: string[],
  ): UnifiedResult {
    const offset = cursor === undefined ? 0 : Number.parseInt(cursor, 10) || 0;
    // The scan pages through the authorized documents under the work ceiling:
    // one row past the ceiling tells the response it is partial. The page the
    // scan returns is bounded by the configured page size like every other
    // path.
    const rows = this.#options.store
      .query<{
        reference: string;
        revision: string;
        kind: string;
        title: string;
        normalized_title: string;
        normalized_body: string;
        body: string;
        recorded_at: string;
      }>(
        `select reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at
         from search_documents order by reference limit ? offset ?`,
        this.#options.workCeiling + 1,
        offset,
      )
      .map((row) => this.#documentOfRow(row));
    const hits: UnifiedHit[] = [];
    let scanned = 0;
    let complete = true;
    for (const document of rows) {
      if (scanned >= this.#options.workCeiling) {
        complete = false;
        break;
      }
      if (!this.#admits(document.kind, kinds, document.recordedAt, this.#dates) || !authorized.has(document.reference)) continue;
      scanned += 1;
      const inTitle = document.normalizedTitle.includes(character);
      const inBody = document.normalizedBody.includes(character);
      if (inTitle || inBody) hits.push(this.#hitOf(document, character, inTitle, terms));
    }
    const bounded = hits.slice(0, this.#options.pageSize);
    const nextCursor = !complete || hits.length > bounded.length ? String(offset + this.#options.workCeiling) : undefined;
    return {
      queryId: randomUUID(),
      snapshotRevision: this.#snapshotRevision(),
      hits: this.#rank(bounded, character),
      ...(nextCursor === undefined ? {} : { nextCursor }),
      completeness: complete && hits.length <= bounded.length ? "complete" : "partial",
    };
  }

  /**
   * Ranks verified hits: exact normalized title equality, then title-prefix,
   * title-substring, then body-only; within each category distinct matched
   * terms, occurrence count, recorded time descending and stable identity.
   */
  #rank(hits: UnifiedHit[], normalizedQuery: string): UnifiedHit[] {
    const category = (hit: UnifiedHit): number => {
      const normalizedTitle = normalize(hit.title);
      if (normalizedTitle === normalizedQuery) return 0;
      if (normalizedTitle.startsWith(normalizedQuery)) return 1;
      if (normalizedTitle.includes(normalizedQuery)) return 2;
      return 3;
    };
    return hits.sort((a, b) => {
      const byCategory = category(a) - category(b);
      if (byCategory !== 0) return byCategory;
      if (a.matchedTerms !== b.matchedTerms) return b.matchedTerms - a.matchedTerms;
      if (a.occurrences !== b.occurrences) return b.occurrences - a.occurrences;
      if (a.recordedAt !== b.recordedAt) return b.recordedAt.localeCompare(a.recordedAt);
      // "stable kind/reference identity": the kind is part of the tie-break, so
      // two kinds sharing a reference shape do not order arbitrarily.
      if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
      return a.reference.localeCompare(b.reference);
    });
  }
}
