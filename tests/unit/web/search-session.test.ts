import { expect, it } from "vitest";
import { createSearchSession, type SearchPage } from "../../../app/link/search-session.js";

it("discards superseded queries and never appends a page from another snapshot", async () => {
  const pending = new Map<string, (page: SearchPage) => void>();
  const search = createSearchSession((request) => new Promise((resolve) => pending.set(request.cursor ?? request.text, resolve)), () => "query");
  const older = search.submit("old");
  const latest = search.submit("new");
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
