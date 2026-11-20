/**
 * The filters one search is narrowed by.
 *
 * `docs/views/global-search.md` §Page contract declares `text`, `kinds`, `tagKeys`, `tagMode`,
 * `date` and `pageSize` on the request, and the host accepts all of them. The client previously
 * sent only text and one kind, so a reader could not use the filters the contract promises even
 * though the search engine implements them.
 */
export interface SearchCriteria {
  text: string;
  kind?: SearchHit["kind"];
  /** Several kinds at once; `kind` is the single-kind shorthand a link may carry. */
  kinds?: SearchHit["kind"][];
  tagKeys?: string[];
  tagMode?: "all" | "any";
  /**
   * A half-open `[from, until)` window on the object's recorded time.
   *
   * `timeZone` is carried because the contract derives the instants from the selected zone: a
   * calendar day is local midnight there, not UTC.
   */
  date?: { from: string; until: string; timeZone: string };
}

const SEARCH_KINDS: readonly SearchHit["kind"][] = ["run", "fork", "memory", "probe", "presentation", "toolset"];

function isSearchKind(value: unknown): value is SearchHit["kind"] {
  return typeof value === "string" && (SEARCH_KINDS as readonly string[]).includes(value);
}

export function readSearchCriteria(value: Record<string, unknown>): SearchCriteria | undefined {
  if (typeof value.text !== "string") return undefined;
  const criteria: SearchCriteria = { text: value.text };

  const kind = value.kind;
  if (kind !== undefined) {
    // An unknown kind is invalid input rather than a filter that silently matches nothing.
    if (!isSearchKind(kind)) return undefined;
    criteria.kind = kind;
  }
  const kinds = value.kinds;
  if (kinds !== undefined) {
    if (!Array.isArray(kinds) || !kinds.every(isSearchKind)) return undefined;
    criteria.kinds = kinds;
  }
  const tagKeys = value.tagKeys;
  if (tagKeys !== undefined) {
    if (!Array.isArray(tagKeys) || !tagKeys.every((key) => typeof key === "string")) return undefined;
    criteria.tagKeys = tagKeys;
  }
  const tagMode = value.tagMode;
  if (tagMode === "all" || tagMode === "any") criteria.tagMode = tagMode;
  else if (tagMode !== undefined) return undefined;

  const date = value.date;
  if (date !== undefined) {
    if (typeof date !== "object" || date === null) return undefined;
    const range = date as Record<string, unknown>;
    if (typeof range["from"] !== "string" || typeof range["until"] !== "string" || typeof range["timeZone"] !== "string") return undefined;
    criteria.date = { from: range["from"], until: range["until"], timeZone: range["timeZone"] };
  }
  return criteria;
}

export interface SearchHit {
  kind: "run" | "fork" | "memory" | "probe" | "presentation" | "toolset";
  title: string;
  excerpt: string;
  recordRef: string;
  revision: string;
  anchor?: string;
  recordedAt: string;
}

export interface SearchPage {
  queryId: string;
  snapshotRevision: string;
  hits: SearchHit[];
  completeness: "complete" | "partial";
  state: "ok" | "partial" | "unavailable";
  nextCursor?: string;
}

interface SearchRequest {
  queryId: string;
  text: string;
  kinds?: SearchHit["kind"][];
  tagKeys?: string[];
  tagMode?: "all" | "any";
  date?: { from: string; until: string; timeZone: string };
  cursor?: string;
}

/**
 * What the page is showing.
 *
 * The filters are carried beside the results because a page has to be able to say what narrowed
 * it: a reader looking at three hits needs to know whether the other two filters were applied or
 * lost, and a restored page re-runs the same request from them.
 */
export interface SearchState {
  text: string;
  kind?: SearchHit["kind"];
  kinds?: SearchHit["kind"][];
  tagKeys?: string[];
  tagMode?: "all" | "any";
  date?: { from: string; until: string; timeZone: string };
  status: "idle" | "loading" | "ready" | "error" | "restart";
  page?: SearchPage;
}

export class SearchRestart extends Error {}

/** The request one criteria set submits, without the identities the session owns. */
function requestOf(criteria: SearchCriteria): Omit<SearchRequest, "queryId"> {
  return {
    text: criteria.text,
    ...(criteria.kinds !== undefined ? { kinds: criteria.kinds } : criteria.kind === undefined ? {} : { kinds: [criteria.kind] }),
    ...(criteria.tagKeys === undefined ? {} : { tagKeys: criteria.tagKeys }),
    ...(criteria.tagMode === undefined ? {} : { tagMode: criteria.tagMode }),
    ...(criteria.date === undefined ? {} : { date: criteria.date }),
  };
}

export function createSearchSession(read: (request: SearchRequest) => Promise<SearchPage>, nextId: () => string) {
  let current: SearchState = { text: "", status: "idle" };
  let generation = 0;

  async function request(criteria: SearchCriteria, previous?: SearchPage, cursor?: string): Promise<void> {
    const id = ++generation;
    // A continuation restates the query it continues; a new submission asks for a new one. Using
    // the previous identity for a fresh query would make the response look like a mismatch.
    const queryId = cursor === undefined ? nextId() : previous?.queryId ?? nextId();
    // Every filter is restated on the state, so the page can show what narrowed it even while the
    // request is in flight and if it fails.
    current = { ...criteria, status: "loading", ...(previous === undefined ? {} : { page: previous }) };
    try {
      const page = await read({ ...requestOf(criteria), queryId, ...(cursor === undefined ? {} : { cursor }) });
      if (id !== generation) return;
      if (previous !== undefined && page.snapshotRevision !== previous.snapshotRevision) {
        // `docs/views/global-search.md` §Ordering and snapshots: "An old page never silently mixes
        // revisions." A continuation answered from another snapshot is a restart, not a longer list.
        current = { ...current, status: "restart" };
      } else if (page.queryId !== queryId) {
        /**
         * `docs/views/global-search.md` §Ordering and snapshots: "The client discards a slower
         * response for a superseded query ID." A page answered under a different identity is not
         * this request's answer — its filters may be another query's — so showing it under this
         * state would attribute one search's results to another's filters.
         */
        current = { ...current, status: "restart" };
      } else if (page.state === "unavailable") {
        current = { ...current, status: "error" };
      } else {
        current = { ...criteria, status: "ready", page: previous === undefined ? page : { ...page, hits: [...previous.hits, ...page.hits] } };
      }
    } catch (error) {
      if (id === generation) current = { ...current, status: error instanceof SearchRestart ? "restart" : "error" };
    }
  }

  return {
    state: () => current,
    submit: (criteria: SearchCriteria) => request(criteria),
    async more() {
      const { page, status } = current;
      if (status !== "ready" || page?.nextCursor === undefined) return;
      // The committed filters are restated with the cursor: a page that arrived under a filter
      // must not be continued under a different one.
      const { text, kind, kinds, tagKeys, tagMode, date } = current;
      await request({ text, ...(kind === undefined ? {} : { kind }), ...(kinds === undefined ? {} : { kinds }),
        ...(tagKeys === undefined ? {} : { tagKeys }), ...(tagMode === undefined ? {} : { tagMode }),
        ...(date === undefined ? {} : { date }) }, page, page.nextCursor);
    },
    clear() { ++generation; current = { text: "", status: "idle" }; },
  };
}
