import { expect, it } from "vitest";
import { createSearchSession, type SearchPage } from "../../../app/link/search-session.js";

it("keeps the submitted kind filter on subsequent pages and drops results after reset", async () => {
  const requests: unknown[] = [];
  const search = createSearchSession(async (request) => {
    requests.push(request);
    return { queryId: request.queryId, snapshotRevision: "1", hits: [], completeness: "partial", state: "partial", nextCursor: "p2" };
  }, () => "id");
  await search.submit({ text: "notes", kind: "memory" });
  await search.more();
  expect(requests).toEqual([
    { text: "notes", queryId: "id", kinds: ["memory"] },
    { text: "notes", queryId: "id", kinds: ["memory"], cursor: "p2" },
  ]);
  search.clear();
  expect(search.state()).toEqual({ text: "", status: "idle" });
});

it("does not publish a pending response after the session is cleared", async () => {
  let respond: (page: SearchPage) => void = () => { throw new Error("no search request"); };
  const search = createSearchSession(() => new Promise((resolve) => { respond = resolve; }), () => "id");
  const pending = search.submit({ text: "previous query" });
  search.clear();
  respond({ queryId: "id", snapshotRevision: "1", hits: [], completeness: "complete", state: "ok" });
  await pending;
  expect(search.state()).toEqual({ text: "", status: "idle" });
});

it("discards superseded queries and never appends a page from another snapshot", async () => {
  const pending = new Map<string, (page: SearchPage) => void>();
  const search = createSearchSession((request) => new Promise((resolve) => pending.set(request.cursor ?? request.text, resolve)), () => "query");
  const older = search.submit({ text: "old" });
  const latest = search.submit({ text: "new" });
  const page = { queryId: "query", snapshotRevision: "1", hits: [], completeness: "partial", nextCursor: "page-two", state: "partial" } as const;
  pending.get("new")?.({ ...page, hits: [] });
  await latest;
  pending.get("old")?.({ ...page, hits: [], snapshotRevision: "old" });
  await older;
  expect(search.state()).toMatchObject({ text: "new", page: { snapshotRevision: "1" } });
  const more = search.more();
  pending.get("page-two")?.({ ...page, hits: [], snapshotRevision: "changed" });
  await more;
  expect(search.state()).toMatchObject({ text: "new", status: "restart", page: { snapshotRevision: "1" } });
});

it("discards a response answered under a different query identity", async () => {
  /**
   * `docs/views/global-search.md` §Ordering and snapshots: "The client discards a slower response
   * for a superseded query ID." A page whose identity is not the one this request asked for may
   * belong to another query, so showing it under this state would attribute one search's results
   * to another's filters.
   */
  const search = createSearchSession(
    async () => ({ queryId: "someone-else", snapshotRevision: "1", hits: [], completeness: "complete", state: "ok" }),
    () => "asked-for",
  );
  await search.submit({ text: "notes" });

  expect(search.state()).toMatchObject({ text: "notes", status: "restart" });
  expect(search.state().page).toBeUndefined();
});
