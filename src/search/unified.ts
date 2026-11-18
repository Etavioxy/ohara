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

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ExecutionStore } from "../storage/execution-store.js";

/**
 * The object kinds the contract admits.
 *
 * `docs/views/global-search.md` §Query and result declares them as
 * `SearchObjectKind`; typing the sources and hits with it is what stops a
 * composition root from labelling a result with a kind the contract does not
 * have — "cli" was exactly that, and a client cannot filter or render a kind
 * outside the union.
 */
export type SearchObjectKind = "run" | "fork" | "probe" | "memory" | "presentation" | "toolset";

export interface UnifiedSource {
  kind: SearchObjectKind;
  reference: string;
  revision: string;
  title: string;
  body: string;
  recordedAt: string;
  /**
   * The normalized tags the source revision carries.
   *
   * `docs/views/global-search.md` §Ngram storage: "Tags remain structured
   * revision-bound relations under [probe-retrieval](../probe-retrieval.md),
   * not magic words interpolated into MATCH." Present only on kinds that have
   * tags; a tag filter selects Probe objects and excludes the rest.
   */
  tags?: string[];
  authorize(): boolean;
}

export interface UnifiedHit {
  kind: SearchObjectKind;
  /**
   * The record the hit names, as `docs/views/global-search.md` §Unified Search
   * declares the field.
   */
  recordRef: string;
  revision: string;
  title: string;
  excerpt: string;
  /**
   * The matched spans in the original body's bytes.
   *
   * `docs/views/global-search.md` §Unified Search declares them on every hit, so a
   * client can highlight without re-deriving the mapping from normalized text.
   */
  originalByteRanges: { start: number; end: number }[];
  /**
   * A stable reference to this match within this revision.
   *
   * The same source revision must yield stable anchors before and after an index
   * rebuild, so the anchor is derived from the revision and the match position,
   * never from an index row.
   */
  anchor?: string;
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
  /**
   * How the answer came about.
   *
   * §Observable checks: "Tests distinguish no result, partial scan, unavailable
   * storage and missing permission." `ok` with an empty page is no result;
   * `partial` is a bounded scan; `unavailable` means the index could not be read.
   * An unavailable answer must not read as "nothing matched", which is why it
   * carries `partial` rather than `complete`. Inaccessible records are excluded
   * rather than reported, so there is no fourth state for them.
   */
  state: "ok" | "partial" | "unavailable";
  /**
   * Why a filter removed kinds from the result, when one did.
   *
   * `docs/views/global-search.md` §Ngram storage: "Tag filters select Probe
   * objects; unrelated kinds are excluded with a visible filter explanation
   * rather than silently ignoring tags."
   */
  filterExplanation?: string;
}

export interface UnifiedSearchOptions {
  store: ExecutionStore;
  /** The work ceiling a single-character scan may spend before going partial. */
  workCeiling: number;
  /** The page size every search is bounded by; the contract bounds it by configuration. */
  pageSize: number;
  /** The sources the projections are rebuilt from; supplied by the host. */
  sources(): UnifiedSource[];
  /**
   * The host, principal and policy revision a cursor is bound to.
   *
   * `docs/views/global-search.md` §Ordering and snapshots: "A cursor binds
   * canonical request, host, principal, policy revision and source-index
   * snapshot." A caller that cannot name these still gets a cursor bound to the
   * request and the snapshot; it does not get one that ignores them.
   */
  binding?(): { hostId: string; principalId: string; policyRevision: string };
  /**
   * The key a continuation is authenticated with.
   *
   * §Ordering and snapshots binds a cursor to the request, host, principal,
   * policy revision and snapshot. A digest over the payload is not a binding: the
   * payload is what a caller controls, so anyone can edit a position and
   * recompute it. A key the caller does not hold makes an edited continuation
   * fail authentication instead of resuming from a position the host never
   * issued. Absent for a store with no host to hold one.
   */
  cursorKey?: Buffer;
}

/** The kinds `docs/views/global-search.md` §Query and result admits. */
export const SEARCH_OBJECT_KINDS: readonly SearchObjectKind[] = [
  "run",
  "fork",
  "probe",
  "memory",
  "presentation",
  "toolset",
];

const isSearchObjectKind = (value: unknown): value is SearchObjectKind =>
  typeof value === "string" && (SEARCH_OBJECT_KINDS as readonly string[]).includes(value);

/** The request `docs/views/global-search.md` §Query and result declares. */
export interface UnifiedSearchRequest {
  queryId?: string;
  text: string;
  kinds?: SearchObjectKind[];
  tagKeys?: string[];
  tagMode?: "all" | "any";
  date?: {
    from: string;
    until: string;
    timeZone: string;
    /** `from` resolved in the selected zone, as the instant a filter compares. */
    instantFrom?: string;
    /** `until` resolved in the selected zone, as the instant a filter compares. */
    instantUntil?: string;
  };
  cursor?: string;
  pageSize?: number;
}

/**
 * Turns a calendar date into the instant a time zone places it at.
 *
 * `docs/views/global-search.md` §Ngram storage: date filters use "half-open
 * `[from, until)` instants derived from the selected timezone". A bare
 * `2026-01-01` is local midnight in that zone, not UTC midnight; reading it as
 * UTC would shift the window by the zone's offset. A value that already carries
 * an instant is used as given, because the caller named an instant.
 *
 * The offset is solved at midnight rather than sampled at noon: a zone whose
 * transition happens near midnight has a different offset at noon, and applying
 * noon's offset to the boundary moves the day by an hour. The zone's wall-clock
 * reading is what is compared, so a day whose midnight does not exist begins at
 * the transition instead.
 */
export function instantOfDate(date: string, timeZone: string): string | undefined {
  if (Number.isNaN(Date.parse(date))) return undefined;
  // A date with no time component is a calendar day in the selected zone.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Date(date).toISOString();
  const wallClock = localWallClockOf(date, timeZone);
  if (wallClock === undefined) return undefined;
  return wallClock;
}

/** The UTC instant whose wall clock in `timeZone` reads `date` at its earliest. */
function localWallClockOf(date: string, timeZone: string): string | undefined {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    // An unknown time-zone identifier is a malformed request, not UTC.
    return undefined;
  }

  // The wall clock a candidate instant reads in this zone, as a comparable string.
  const readsAs = (instant: number): string => {
    const parts = formatter.formatToParts(new Date(instant));
    const field = (type: string): string => parts.find((part) => part.type === type)?.value ?? "00";
    // `formatToParts` renders midnight as 24 in some locales; normalize it.
    const hour = field("hour") === "24" ? "00" : field("hour");
    return `${field("year")}-${field("month")}-${field("day")}T${hour}:${field("minute")}:${field("second")}`;
  };

  // Search a window around the naive interpretation for the instant that reads
  // as the requested midnight. The window is two days either side, which covers
  // every offset in use, including a transition on the day itself.
  const naive = Date.parse(`${date}T00:00:00Z`);
  const target = `${date}T00:00:00`;
  let best: number | undefined;
  for (let delta = -36 * 60; delta <= 36 * 60; delta += 1) {
    const candidate = naive + delta * 60_000;
    const reading = readsAs(candidate);
    if (reading === target) {
      // The earliest instant that reads as local midnight: a repeated hour
      // belongs to its first occurrence.
      if (best === undefined || candidate < best) best = candidate;
    }
  }
  if (best !== undefined) return new Date(best).toISOString();

  // A day whose midnight does not exist begins at the transition, which is the
  // first instant whose local date is that date.
  for (let delta = -36 * 60; delta <= 36 * 60; delta += 1) {
    const candidate = naive + delta * 60_000;
    if (readsAs(candidate).startsWith(date)) return new Date(candidate).toISOString();
  }
  return undefined;
}

/**
 * Validates a search request, refusing one the contract does not describe.
 *
 * `docs/host-connection-protocol.md` §HTTP surface: "The route schemas refer to
 * their owners ... search to [global-search](views/global-search.md)". A kind
 * outside `SearchObjectKind` and a mode outside `all`/`any` are invalid input,
 * not filters that silently match nothing; the date range carries a time zone
 * because the contract's date filter derives its instants from one.
 */
export function parseUnifiedSearchRequest(payload: Record<string, unknown>): UnifiedSearchRequest | undefined {
  const text = payload["text"];
  if (typeof text !== "string") return undefined;

  const queryId = payload["queryId"];
  if (queryId !== undefined && (typeof queryId !== "string" || queryId.length === 0)) return undefined;

  let kinds: SearchObjectKind[] | undefined;
  const rawKinds = payload["kinds"];
  if (rawKinds !== undefined) {
    if (!Array.isArray(rawKinds)) return undefined;
    if (rawKinds.length > 0) {
      if (!rawKinds.every(isSearchObjectKind)) return undefined;
      kinds = rawKinds as SearchObjectKind[];
    }
  }

  let tagKeys: string[] | undefined;
  const rawTagKeys = payload["tagKeys"];
  if (rawTagKeys !== undefined) {
    if (!Array.isArray(rawTagKeys) || !rawTagKeys.every((key): key is string => typeof key === "string")) {
      return undefined;
    }
    if (rawTagKeys.length > 0) tagKeys = rawTagKeys as string[];
  }

  const tagMode = payload["tagMode"];
  if (tagMode !== undefined && tagMode !== "all" && tagMode !== "any") return undefined;

  const rawDate = payload["date"];
  let date: UnifiedSearchRequest["date"];
  if (rawDate !== undefined) {
    if (typeof rawDate !== "object" || rawDate === null) return undefined;
    const candidate = rawDate as Record<string, unknown>;
    const from = candidate["from"];
    const until = candidate["until"];
    const timeZone = candidate["timeZone"];
    if (typeof from !== "string" || typeof until !== "string" || typeof timeZone !== "string") return undefined;
    const instantFrom = instantOfDate(from, timeZone);
    const instantUntil = instantOfDate(until, timeZone);
    // An unknown time zone or an unparsable bound is malformed input, not a
    // request to fall back to UTC.
    if (instantFrom === undefined || instantUntil === undefined) return undefined;
    date = { from, until, timeZone, instantFrom, instantUntil };
  }

  const cursor = payload["cursor"];
  if (cursor !== undefined && typeof cursor !== "string") return undefined;

  const pageSize = payload["pageSize"];
  if (pageSize !== undefined && (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize <= 0)) {
    return undefined;
  }

  return {
    text,
    ...(queryId === undefined ? {} : { queryId }),
    ...(kinds === undefined ? {} : { kinds }),
    ...(tagKeys === undefined ? {} : { tagKeys }),
    ...(tagMode === undefined ? {} : { tagMode }),
    ...(date === undefined ? {} : { date }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(pageSize === undefined ? {} : { pageSize }),
  };
}

/** Compares two hex tags in constant time. */
function timingSafeEqualStrings(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/** Bookkeeping the projections cannot carry themselves: the snapshot identity. */
const SNAPSHOT_META_KEY = "snapshot";

const cursorDigest = (body: string): string => createHash("sha256").update(`ohara-search-cursor\n${body}`).digest("hex").slice(0, 16);

/** The key a fresh search signs its continuations with, when the host has none. */
const FALLBACK_CURSOR_KEY = randomBytes(32);

interface CursorPayload {
  version: 1;
  queryId: string;
  /** The canonical request the cursor belongs to, as a digest. */
  request: string;
  snapshotRevision: string;
  /** Where the continuation resumes: a position in the projection the scan walked. */
  offset: number;
  /** The host, principal and policy revision, as a digest, when the host names them. */
  binding?: string;
}

/**
 * A continuation that cannot be used for the request it was presented with.
 *
 * `docs/views/global-search.md` §Ordering and snapshots: "Expired or invalidated
 * snapshots request a visible restart" — the refusal is what tells the client
 * to restart rather than answer from two revisions at once.
 */
/**
 * A request the search cannot answer as stated.
 *
 * `docs/views/global-search.md` §Query and result makes the page size "positive
 * and bounded by configuration"; a non-positive one is invalid input rather than
 * a request to fall back to the configured size.
 */
export class UnifiedRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnifiedRequestError";
  }
}

export class UnifiedCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnifiedCursorError";
  }
}

/** A tag selection: the normalized keys and whether all or any must match. */
type TagFilter = { keys: string[]; mode: "all" | "any" };

interface NormalizedDocument {
  kind: SearchObjectKind;
  reference: string;
  revision: string;
  title: string;
  normalizedTitle: string;
  normalizedBody: string;
  body: string;
  recordedAt: string;
  tags: string[];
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
         recorded_at text not null,
         tags_json text not null default '[]'
       )`,
    );
    // An older database has the table without the tags column: `if not exists`
    // does not add one, so the projection is migrated here rather than left to
    // fail every insert.
    const columns = store.query<{ name: string }>(`pragma table_info(search_documents)`).map((row) => row.name);
    if (!columns.includes("tags_json")) {
      store.run(`alter table search_documents add column tags_json text not null default '[]'`);
    }
    store.run(`create table if not exists search_meta (key text primary key, value text not null)`);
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
          `insert into search_documents (reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at, tags_json)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            source.reference,
            source.revision,
            source.kind,
            source.title,
            normalizedTitle,
            normalizedBody,
            source.body,
            source.recordedAt,
            JSON.stringify(source.tags ?? []),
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
      // The snapshot identity is derived from what the rebuild wrote, so a
      // rebuild that replaced the same rows under the same revisions keeps its
      // snapshot — the contract's "recovery rebuilds from authorized source
      // records while preserving identities".
      this.#options.store.run(`insert or replace into search_meta (key, value) values (?, ?)`, [
        SNAPSHOT_META_KEY,
        this.#snapshotOfSources(authorized),
      ]);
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
    /**
     * The query identity the caller assigned.
     *
     * `docs/views/global-search.md` §Query and result names `queryId` first in
     * the request, and §Ordering and snapshots says "the client discards a
     * slower response for a superseded query ID" — which it cannot do if the
     * host replaces the identity it was given. A continuation keeps the identity
     * its cursor carries instead.
     */
    queryId?: string;
    terms?: string[];
    kinds?: readonly SearchObjectKind[];
    recordedFrom?: string;
    recordedUntil?: string;
    cursor?: string;
    tagKeys?: string[];
    tagMode?: "all" | "any";
    /**
     * The page size the caller asked for, bounded by configuration.
     *
     * §Query and result: "Page size is positive and bounded by configuration."
     * The configured size is the ceiling, not a replacement: a caller that asks
     * for fewer gets fewer.
     */
    pageSize?: number;
    /**
     * Whether the source index could be read at all.
     *
     * `docs/views/global-search.md` §Observable checks requires the tests to
     * "distinguish no result, partial scan, unavailable storage and missing
     * permission". An empty answer for any of these would claim the index was
     * searched and held nothing.
     */
    storageAvailable?: boolean;
  }): UnifiedResult {
    // "Whitespace-only text requests filtered browsing": the emptiness test is
    // over the normalized text with surrounding whitespace removed, because three
    // spaces are three characters and would otherwise read as a real query.
    const normalizedQuery = normalize(input.text);
    const trimmedQuery = normalizedQuery.trim();
    const characters = [...trimmedQuery];
    const kinds = input.kinds;
    const terms = (input.terms ?? input.text.split(/\s+/)).map((term) => normalize(term)).filter((term) => term.length > 0);
    const dates = {
      ...(input.recordedFrom === undefined ? {} : { from: input.recordedFrom }),
      ...(input.recordedUntil === undefined ? {} : { until: input.recordedUntil }),
    };
    // An empty tag key list is rejected rather than treated as no filter: the
    // caller asked to narrow by tags and named none.
    if (input.tagKeys !== undefined && input.tagKeys.length === 0) {
      throw new UnifiedCursorError("a tag filter needs at least one key; an empty list is not no filter");
    }
    const tagFilter =
      input.tagKeys === undefined ? undefined : { keys: input.tagKeys.map(normalize), mode: input.tagMode ?? "all" };
    if (input.pageSize !== undefined && (!Number.isInteger(input.pageSize) || input.pageSize <= 0)) {
      throw new UnifiedRequestError("the page size must be a positive integer");
    }
    // The caller's page size never exceeds the configured one: configuration is
    // the bound, not a default.
    const pageSize =
      input.pageSize === undefined ? this.#options.pageSize : Math.min(input.pageSize, this.#options.pageSize);
    const request = this.#requestDigest(trimmedQuery, kinds, terms, dates, tagFilter, pageSize);
    const snapshotRevision = this.#snapshotRevision();
    // A cursor names its own query, so a continuation returns the query it
    // continues rather than a new identity every page.
    const continuation = input.cursor === undefined ? undefined : this.#decodeCursor(input.cursor, request, snapshotRevision);
    const queryId = continuation?.cursor.queryId ?? input.queryId ?? randomUUID();
    // `docs/views/global-search.md`: "Revocation invalidates results, snippets,
    // facets and cached pages." The authorized set is re-evaluated at query
    // time — not at index time — so a permission revoked after indexing leaves
    // the results with the revocation applied.
    // §Observable checks: "Tests distinguish no result, partial scan, unavailable
    // storage and missing permission." An unreadable index is answered before any
    // projection runs, so it cannot be mistaken for an empty window; and a query
    // whose entire authorized set is empty because the sources refused it is a
    // permission answer, not "nothing exists".
    if (input.storageAvailable === false) {
      return { queryId, snapshotRevision, hits: [], completeness: "partial", state: "unavailable" };
    }
    const sources = this.#options.sources();
    // `docs/views/global-search.md` §Indexed material: "inaccessible records are
    // excluded." Excluded means indistinguishable from absent: a state that said
    // "records exist but you may not read them" would disclose their existence,
    // which §Authorized discovery and the host protocol both forbid. A query whose
    // every candidate is unreadable therefore answers as an ordinary complete
    // empty result.
    const authorized = new Set(sources.filter((source) => source.authorize()).map((source) => source.reference));
    this.#dates = dates;

    // §Query and result: "Whitespace-only text requests filtered browsing;
    // without text or filters it shows recent authorized objects rather than
    // scanning all bodies." Both are browsing: the same walk as the bounded scan,
    // with no character to match and the recent-first ordering instead of term
    // ranking.
    if (characters.length === 0) {
      return this.#browse(kinds, authorized, continuation?.cursor, tagFilter, pageSize, {
        queryId,
        request,
        snapshotRevision,
      });
    }

    const hits =
      characters.length >= 3
        ? this.#projectedSearch(trimmedQuery, kinds, authorized, terms, tagFilter)
        : characters.length === 2
          ? this.#bigramSearch(trimmedQuery, kinds, authorized, terms, tagFilter)
          : [];
    const explanation =
      tagFilter === undefined ? undefined : "the tag filter selects Probe objects, so other kinds are excluded";
    if (characters.length >= 2) {
      return this.#withExplanation(
        this.#paged(queryId, snapshotRevision, request, hits, continuation?.cursor.offset ?? 0, pageSize),
        explanation,
      );
    }
    return this.#withExplanation(
      this.#boundedScan(trimmedQuery[0]!, kinds, authorized, continuation?.cursor, terms, tagFilter, pageSize, {
        queryId,
        request,
        snapshotRevision,
      }),
      explanation,
    );
  }

  /**
   * The identity of a request, so a cursor cannot be replayed against another.
   *
   * `docs/views/global-search.md` §Ordering and snapshots: "Changes to a filter
   * start a new query." Kinds, dates, terms, the text and the page size are the
   * canonical request; changing any of them makes a different query.
   */
  #requestDigest(
    text: string,
    kinds: readonly SearchObjectKind[] | undefined,
    terms: string[],
    dates: { from?: string; until?: string },
    tagFilter: TagFilter | undefined,
    pageSize: number,
  ): string {
    return cursorDigest(
      JSON.stringify([
        text,
        [...(kinds ?? [])].sort(),
        [...new Set(terms)].sort(),
        dates.from ?? "",
        dates.until ?? "",
        tagFilter === undefined ? "" : [tagFilter.mode, [...tagFilter.keys].sort()],
        pageSize,
      ]),
    );
  }

  /** The references the sources' current authorization admits.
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

  /** Attaches the filter explanation a tag request owes its reader. */
  #withExplanation(result: UnifiedResult, explanation: string | undefined): UnifiedResult {
    return explanation === undefined ? result : { ...result, filterExplanation: explanation };
  }

  /** Bounds every search to the configured page size, with a continuation. */
  #paged(
    queryId: string,
    snapshotRevision: string,
    request: string,
    hits: UnifiedHit[],
    offset: number,
    pageSize: number,
  ): UnifiedResult {
    const page = hits.slice(offset, offset + pageSize);
    const consumed = offset + page.length;
    if (consumed >= hits.length && offset === 0) {
      return { queryId, snapshotRevision, hits: page, completeness: "complete", state: "ok" };
    }
    const cursor =
      consumed >= hits.length
        ? undefined
        : this.#encodeCursor({ version: 1, queryId, request, snapshotRevision, offset: consumed, ...this.#bindingDigest() });
    return {
      queryId,
      snapshotRevision,
      hits: page,
      ...(cursor === undefined ? {} : { nextCursor: cursor }),
      completeness: consumed >= hits.length ? "complete" : "partial",
      // A bounded scan that stopped at its ceiling is a partial answer; one that
      // exhausted the window is not.
      state: consumed >= hits.length ? "ok" : "partial",
    };
  }

  /**
   * The current snapshot identity.
   *
   * `docs/views/global-search.md` §Ordering and snapshots: a cursor binds "the
   * source-index snapshot", and an expired or invalidated one "request[s] a
   * visible restart". The identity is derived from what the rebuild wrote — the
   * references, revisions and kinds it published — so a rebuild that reproduces
   * the same projection keeps its snapshot and a changed one does not.
   */
  #snapshotRevision(): string {
    const row = this.#options.store
      .query<{ value: string }>(`select value from search_meta where key = ?`, SNAPSHOT_META_KEY)
      .at(0);
    return `index-${row?.value ?? "empty"}`;
  }

  /** The digest of what the rebuild published, used as the snapshot identity. */
  #snapshotOfSources(sources: UnifiedSource[]): string {
    return cursorDigest(
      [...sources]
        .map((source) => `${source.kind}\u0000${source.reference}\u0000${source.revision}`)
        .sort()
        .join("\u0001"),
    );
  }

  /** The host, principal and policy revision this query runs under, when named. */
  #bindingDigest(): { binding?: string } {
    const binding = this.#options.binding?.();
    if (binding === undefined) return {};
    return { binding: cursorDigest(`${binding.hostId}\u0000${binding.principalId}\u0000${binding.policyRevision}`) };
  }

  /**
   * Encodes a continuation.
   *
   * The payload is returned with a digest of its own body so a caller cannot
   * edit another query's positions into this one; the fields themselves are
   * opaque to the client, which is all the contract asks of them.
   */
  #encodeCursor(payload: CursorPayload): string {
    const body = JSON.stringify(payload);
    return Buffer.from(JSON.stringify({ body, digest: this.#cursorMac(body) }), "utf8").toString("base64url");
  }

  /** The authentication tag over a continuation's body, keyed by this host. */
  #cursorMac(body: string): string {
    const key = this.#options.cursorKey ?? FALLBACK_CURSOR_KEY;
    return createHmac("sha256", key).update(`ohara-search-cursor\n${body}`).digest("hex").slice(0, 32);
  }

  /**
   * Decodes a continuation, refusing one that belongs to another request or a
   * superseded snapshot.
   *
   * `docs/views/global-search.md` §Ordering and snapshots: "Expired or
   * invalidated snapshots request a visible restart; an old page never silently
   * mixes revisions." A refusal is how the client learns to restart: answering
   * the page anyway would mix the two revisions in one result set.
   */
  #decodeCursor(
    cursor: string,
    request: string,
    snapshotRevision: string,
  ): { cursor: CursorPayload } {
    let payload: CursorPayload;
    try {
      const envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { body?: unknown; digest?: unknown };
      if (typeof envelope.body !== "string" || typeof envelope.digest !== "string") throw new Error("malformed");
      // Authentication before interpretation: an edited body fails here rather
      // than being read into a position the host never issued.
      if (!timingSafeEqualStrings(envelope.digest, this.#cursorMac(envelope.body))) throw new Error("unauthenticated");
      payload = JSON.parse(envelope.body) as CursorPayload;
    } catch {
      throw new UnifiedCursorError("the cursor is not a continuation this search issued");
    }
    if (payload.version !== 1 || payload.request !== request) {
      throw new UnifiedCursorError("the cursor belongs to a different query; restart the search");
    }
    if (payload.snapshotRevision !== snapshotRevision) {
      throw new UnifiedCursorError("the cursor was bound to a superseded snapshot; restart the search");
    }
    const binding = this.#bindingDigest().binding;
    if (payload.binding !== binding) {
      throw new UnifiedCursorError("the cursor was bound to another host, principal or policy revision; restart the search");
    }
    return { cursor: payload };
  }

  #admits(
    kind: SearchObjectKind,
    kinds: readonly SearchObjectKind[] | undefined,
    recordedAt: string,
    dates: { from?: string; until?: string } | undefined,
  ): boolean {
    // `docs/views/global-search.md`: date filters use the object's recorded
    // timestamp and half-open `[from, until)` instants. The comparison is by
    // instant, not by string: two spellings of the same moment ("Z" and ".000Z")
    // would otherwise order against each other, and a time zone's bounds are
    // converted to instants before they get here.
    if (kinds !== undefined && !kinds.includes(kind)) return false;
    if (dates?.from !== undefined && Date.parse(recordedAt) < Date.parse(dates.from)) return false;
    if (dates?.until !== undefined && Date.parse(recordedAt) >= Date.parse(dates.until)) return false;
    return true;
  }

  #projectedSearch(
    normalizedQuery: string,
    kinds: readonly SearchObjectKind[] | undefined,
    authorized: Set<string>,
    terms: string[],
    tagFilter: TagFilter | undefined,
  ): UnifiedHit[] {
    // The query compiler emits a bound, quoted candidate term: an embedded
    // double quote is doubled, so user quotes, punctuation, `%` and `_` cannot
    // become FTS grammar (`docs/views/global-search.md` §Ngram storage).
    const quoted = normalizedQuery.replace(/"/g, '""');
    const candidates = this.#options.store
      .query<{ reference: string }>(`select reference from search_trigram where search_trigram match ?`, `"${quoted}"`)
      .map((row) => row.reference)
      .filter((reference) => authorized.has(reference));
    return this.#verifyAndRank(candidates, normalizedQuery, kinds, terms, tagFilter);
  }

  #bigramSearch(
    normalizedQuery: string,
    kinds: readonly SearchObjectKind[] | undefined,
    authorized: Set<string>,
    terms: string[],
    tagFilter: TagFilter | undefined,
  ): UnifiedHit[] {
    const candidates = this.#options.store
      .query<{ reference: string }>(`select reference from search_bigram where gram = ?`, normalizedQuery)
      .map((row) => row.reference)
      .filter((reference) => authorized.has(reference));
    return this.#verifyAndRank(candidates, normalizedQuery, kinds, terms, tagFilter);
  }

  /**
   * Verifies candidates by literal normalized substring against the indexed
   * source revision, then ranks them.
   */
  #verifyAndRank(
    candidates: string[],
    normalizedQuery: string,
    kinds: readonly SearchObjectKind[] | undefined,
    terms: string[],
    tagFilter: TagFilter | undefined,
  ): UnifiedHit[] {
    const hits: UnifiedHit[] = [];
    const seen = new Set<string>();
    for (const reference of candidates) {
      if (seen.has(reference)) continue;
      seen.add(reference);
      const document = this.#documentOf(reference);
      if (document === undefined || !this.#admitsTags(document, tagFilter)) continue;
      if (!this.#admits(document.kind, kinds, document.recordedAt, this.#dates)) continue;
      const inTitle = document.normalizedTitle.includes(normalizedQuery);
      const inBody = document.normalizedBody.includes(normalizedQuery);
      if (!inTitle && !inBody) continue;
      hits.push(this.#hitOf(document, normalizedQuery, inTitle, terms));
    }
    return this.#rank(hits, normalizedQuery);
  }

  /**
   * Whether a document survives a tag selection.
   *
   * `docs/views/global-search.md` §Ngram storage: "Tag filters select Probe
   * objects; unrelated kinds are excluded with a visible filter explanation
   * rather than silently ignoring tags." A kind without tags is excluded
   * instead of passed through as if the filter had not been asked for.
   */
  #admitsTags(document: NormalizedDocument, tagFilter: TagFilter | undefined): boolean {
    if (tagFilter === undefined) return true;
    if (document.kind !== "probe") return false;
    return tagFilter.mode === "all"
      ? tagFilter.keys.every((key) => document.tags.includes(key))
      : tagFilter.keys.some((key) => document.tags.includes(key));
  }

  #documentOf(reference: string): NormalizedDocument | undefined {
    const cached = this.#documents.get(reference);
    if (cached !== undefined) return cached;
    const row = this.#options.store
      .query(
        `select reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at, tags_json
         from search_documents where reference = ?`,
        reference,
      )
      .at(0) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return this.#documentOfRow(row);
  }

  #documentOfRow(row: Record<string, unknown>): NormalizedDocument {
    const document: NormalizedDocument = {
      kind: String(row["kind"]) as SearchObjectKind,
      reference: String(row["reference"]),
      revision: String(row["revision"]),
      title: String(row["title"]),
      normalizedTitle: String(row["normalized_title"]),
      normalizedBody: String(row["normalized_body"]),
      body: String(row["body"]),
      recordedAt: String(row["recorded_at"]),
      tags: JSON.parse(String(row["tags_json"] ?? "[]")) as string[],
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
      recordRef: document.reference,
      revision: document.revision,
      title: document.title,
      excerpt,
      ...(position < 0
        ? { originalByteRanges: [] }
        : {
            originalByteRanges: this.#byteRangesOf(original, haystack, position, normalizedQuery.length),
            anchor: `${document.reference}${document.reference.includes("?") ? "&" : "?"}revision=${encodeURIComponent(document.revision)}#match=${this.#byteRangesOf(original, haystack, position, normalizedQuery.length)[0]?.start ?? 0}`,
          }),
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
  /**
   * The original byte ranges a normalized match covers.
   *
   * The mapping walks the same segments the excerpt does: a normalized character
   * may correspond to one original character or to several, so the range is the
   * bytes the matched segments occupy.
   */
  #byteRangesOf(original: string, normalized: string, position: number, length: number): { start: number; end: number }[] {
    let normalizedIndex = 0;
    let startByte = -1;
    let endByte = -1;
    let cursor = 0;
    for (const segment of segmenter.segment(original)) {
      const normalizedSegment = segment.segment.normalize("NFKC").toLowerCase();
      const normalizedLength = [...normalizedSegment].length;
      // The last segment whose expansion covers the match start. A compatibility
      // character can expand (NFKC turns `ﬃ` into `ffi`), so a match inside that
      // expansion begins after this segment's normalized start while still being
      // produced by this segment's own characters.
      const coversStart = normalizedIndex + normalizedLength > position;
      if (!coversStart) {
        normalizedIndex += normalizedLength;
        cursor += segment.segment.length;
        continue;
      }
      if (normalizedIndex >= position + length) break;
      if (startByte < 0) startByte = Buffer.byteLength(original.slice(0, cursor), "utf8");
      endByte = Buffer.byteLength(original.slice(0, cursor + segment.segment.length), "utf8");
      normalizedIndex += normalizedLength;
      cursor += segment.segment.length;
    }
    if (startByte < 0) return [];
    return [{ start: startByte, end: endByte }];
  }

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

  /**
   * Browses the projection without a query term.
   *
   * Rows are read under the same ceiling the characterized scan uses, so
   * "recent authorized objects" is a bounded page with a continuation rather
   * than an unbounded enumeration. The order is recorded time descending, then
   * stable identity — the ordering contract's last two keys, which is all a
   * termless browse can offer.
   */
  #browse(
    kinds: readonly SearchObjectKind[] | undefined,
    authorized: Set<string>,
    continuation: CursorPayload | undefined,
    tagFilter: TagFilter | undefined,
    pageSize: number,
    identity: { queryId: string; request: string; snapshotRevision: string },
  ): UnifiedResult {
    const offset = continuation?.offset ?? 0;
    const hits: UnifiedHit[] = [];
    let consumedRows = offset;
    let exhausted = false;
    while (hits.length < pageSize && consumedRows - offset < this.#options.workCeiling) {
      const row = this.#options.store
        .query<Record<string, unknown>>(
          `select reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at, tags_json
           from search_documents order by recorded_at desc, kind, reference limit 1 offset ?`,
          consumedRows,
        )
        .at(0);
      if (row === undefined) {
        exhausted = true;
        break;
      }
      consumedRows += 1;
      const document = this.#documentOfRow(row);
      if (!this.#admitsTags(document, tagFilter)) continue;
      if (!this.#admits(document.kind, kinds, document.recordedAt, this.#dates)) continue;
      if (!authorized.has(document.reference)) continue;
      hits.push({
        kind: document.kind,
        recordRef: document.reference,
        revision: document.revision,
        title: document.title,
        // A browse has no matched position, so its excerpt is the body's start
        // and its byte ranges are empty: nothing matched, so nothing to highlight.
        excerpt: document.body.slice(0, 80),
        originalByteRanges: [],
        matchedTerms: 0,
        occurrences: 0,
        recordedAt: document.recordedAt,
      });
    }
    const complete = exhausted;
    const cursor = complete
      ? undefined
      : this.#encodeCursor({
          version: 1,
          queryId: identity.queryId,
          request: identity.request,
          snapshotRevision: identity.snapshotRevision,
          offset: consumedRows,
          ...this.#bindingDigest(),
        });
    return {
      queryId: identity.queryId,
      snapshotRevision: identity.snapshotRevision,
      hits,
      ...(cursor === undefined ? {} : { nextCursor: cursor }),
      completeness: complete ? "complete" : "partial",
      state: complete ? "ok" : "partial",
      ...(tagFilter === undefined
        ? {}
        : { filterExplanation: "the tag filter selects Probe objects, so other kinds are excluded" }),
    };
  }

  #boundedScan(
    character: string,
    kinds: readonly SearchObjectKind[] | undefined,
    authorized: Set<string>,
    continuation: CursorPayload | undefined,
    terms: string[],
    tagFilter: TagFilter | undefined,
    pageSize: number,
    identity: { queryId: string; request: string; snapshotRevision: string },
  ): UnifiedResult {
    // The scan resumes where the previous page's work ended, not at a count of
    // rows it happened to pass: a page whose window held only excluded rows
    // would otherwise skip the rows after it.
    const offset = continuation?.offset ?? 0;
    const hits: UnifiedHit[] = [];
    let consumedRows = offset;
    let scanned = 0;
    let exhausted = false;
    // §Ngram storage: "Single-character queries use a bounded authorized source
    // scan; when the work ceiling is reached the response is partial with a
    // continuation." The ceiling bounds the ROWS READ, because reading is the
    // work: a scan that walks every excluded row before its ceiling is reached
    // is not bounded, and one that stops early would answer over rows it never
    // examined.
    while (scanned < this.#options.workCeiling) {
      const row = this.#options.store
        .query<Record<string, unknown>>(
          `select reference, revision, kind, title, normalized_title, normalized_body, body, recorded_at, tags_json
           from search_documents order by reference limit 1 offset ?`,
          consumedRows,
        )
        .at(0);
      if (row === undefined) {
        exhausted = true;
        break;
      }
      consumedRows += 1;
      scanned += 1;
      const document = this.#documentOfRow(row);
      if (!this.#admitsTags(document, tagFilter)) continue;
      if (!this.#admits(document.kind, kinds, document.recordedAt, this.#dates) || !authorized.has(document.reference)) continue;
      const inTitle = document.normalizedTitle.includes(character);
      const inBody = document.normalizedBody.includes(character);
      if (!inTitle && !inBody) continue;
      hits.push(this.#hitOf(document, character, inTitle, terms));
    }
    // §Ordering and snapshots ranks hits before a page is cut: slicing the scan's
    // first matches would put a body-only hit ahead of a title match found later
    // in the walk.
    const ranked = this.#rank(hits, character).slice(0, pageSize);
    // A full page, or a scan that stopped at the ceiling, is a continuation: only
    // a walk that reached the end of the projection is complete.
    const complete = exhausted && ranked.length < pageSize;
    const cursor = complete
      ? undefined
      : this.#encodeCursor({
          version: 1,
          queryId: identity.queryId,
          request: identity.request,
          snapshotRevision: identity.snapshotRevision,
          offset: consumedRows,
          ...this.#bindingDigest(),
        });
    return {
      queryId: identity.queryId,
      snapshotRevision: identity.snapshotRevision,
      hits: ranked,
      ...(cursor === undefined ? {} : { nextCursor: cursor }),
      completeness: complete ? "complete" : "partial",
      state: complete ? "ok" : "partial",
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
      return a.recordRef.localeCompare(b.recordRef);
    });
  }
}
