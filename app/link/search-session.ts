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

interface SearchRequest { text: string; queryId: string; cursor?: string }

export interface SearchState {
  text: string;
  status: "idle" | "loading" | "ready" | "error" | "restart";
  page?: SearchPage;
}

export class SearchRestart extends Error {}

export function createSearchSession(read: (request: SearchRequest) => Promise<SearchPage>, nextId: () => string) {
  let current: SearchState = { text: "", status: "idle" };
  let generation = 0;

  async function request(query: SearchRequest, previous?: SearchPage): Promise<void> {
    const id = ++generation;
    current = { text: query.text, status: "loading", ...(previous === undefined ? {} : { page: previous }) };
    try {
      const page = await read(query);
      if (id !== generation) return;
      if (page.queryId !== query.queryId || (previous !== undefined && page.snapshotRevision !== previous.snapshotRevision)) {
        current = { ...current, status: "restart" };
      } else if (page.state === "unavailable") {
        current = { ...current, status: "error" };
      } else {
        current = { text: query.text, status: "ready", page: previous === undefined ? page : { ...page, hits: [...previous.hits, ...page.hits] } };
      }
    } catch (error) {
      if (id === generation) current = { ...current, status: error instanceof SearchRestart ? "restart" : "error" };
    }
  }

  return {
    state: () => current,
    submit: (text: string) => request({ text, queryId: nextId() }),
    async more() {
      const { page, status, text } = current;
      if (status !== "ready" || page?.nextCursor === undefined) return;
      await request({ text, queryId: page.queryId, cursor: page.nextCursor }, page);
    },
    clear() { ++generation; current = { text: "", status: "idle" }; },
  };
}
