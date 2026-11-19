export interface SearchCriteria {
  text: string;
  kind?: SearchHit["kind"];
}

export function readSearchCriteria(value: Record<string, unknown>): SearchCriteria | undefined {
  if (typeof value.text !== "string") return undefined;
  const kind = value.kind;
  switch (kind) {
    case undefined: return { text: value.text };
    case "run": case "fork": case "memory": case "probe": case "presentation": case "toolset":
      return { text: value.text, kind };
    default: return undefined;
  }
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

interface SearchRequest { text: string; queryId: string; kinds?: SearchHit["kind"][]; cursor?: string }

export interface SearchState {
  text: string;
  kind?: SearchHit["kind"];
  status: "idle" | "loading" | "ready" | "error" | "restart";
  page?: SearchPage;
}

export class SearchRestart extends Error {}

export function createSearchSession(read: (request: SearchRequest) => Promise<SearchPage>, nextId: () => string) {
  let current: SearchState = { text: "", status: "idle" };
  let generation = 0;

  async function request(query: SearchRequest, previous?: SearchPage): Promise<void> {
    const id = ++generation;
    const kind = query.kinds?.[0];
    const criteria = { text: query.text, ...(kind === undefined ? {} : { kind }) };
    current = { ...criteria, status: "loading", ...(previous === undefined ? {} : { page: previous }) };
    try {
      const page = await read(query);
      if (id !== generation) return;
      if (page.queryId !== query.queryId || (previous !== undefined && page.snapshotRevision !== previous.snapshotRevision)) {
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
    submit: (text: string, kind?: SearchHit["kind"]) => request({ text, queryId: nextId(), ...(kind === undefined ? {} : { kinds: [kind] }) }),
    async more() {
      const { page, status, text, kind } = current;
      if (status !== "ready" || page?.nextCursor === undefined) return;
      await request({ text, queryId: page.queryId, cursor: page.nextCursor, ...(kind === undefined ? {} : { kinds: [kind] }) }, page);
    },
    clear() { ++generation; current = { text: "", status: "idle" }; },
  };
}
