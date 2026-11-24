import { describe, expect, it } from "vitest";
import { selectionOf, SessionQueries, startOfDay, type SessionQueryRow } from "../../../app/link/session-query.js";

/**
 * What one mode's query does with the pages it is given.
 *
 * The selection is `docs/run-lifecycle.md` §Session listing's; what a mode keeps and what it does with
 * an answer are `docs/app-workspace.md` §Workspace sidebar's.
 */
const hostId = "host-1";

function row(executionId: string): SessionQueryRow {
  return { executionId, role: "main", startedAt: "2026-01-02T09:00:00.000Z" };
}

describe("a session selection", () => {
  it("asks only for this host, because a selection that named none would include every row", () => {
    expect(selectionOf({ text: "", kind: "any" }, hostId, "UTC")).toEqual({ hostIds: [hostId] });
  });

  it("narrows a chat to released forks and a fork to retaining ones", () => {
    // `docs/run-lifecycle.md` §Fork direction on the record: the App tells a conversation from a
    // task-keeping Fork by the recorded direction, and there is no Chat role to select on.
    expect(selectionOf({ text: "", kind: "chat" }, hostId, "UTC")).toEqual({
      hostIds: [hostId], roles: ["fork"], direction: "release_task",
    });
    expect(selectionOf({ text: "", kind: "fork" }, hostId, "UTC")).toEqual({
      hostIds: [hostId], roles: ["fork"], direction: "retain_task",
    });
    expect(selectionOf({ text: "", kind: "run" }, hostId, "UTC")).toEqual({
      hostIds: [hostId], roles: ["main"],
    });
  });

  it("does not send the text, which the host's selection has no field for", () => {
    expect(selectionOf({ text: "parser", kind: "any" }, hostId, "UTC")).toEqual({ hostIds: [hostId] });
  });

  it("turns an inclusive day range into a half-open interval in the reader's zone", () => {
    // Both days are inclusive, so the upper bound is the start of the following day. An instant at
    // exactly midnight then belongs to one side, not to both.
    const selection = selectionOf(
      { text: "", kind: "any", startDateRange: { firstDay: "2026-01-02", lastDay: "2026-01-03" } },
      hostId,
      "Asia/Tokyo",
    );

    // Tokyo is UTC+9, so local midnight is 15:00 the previous day in UTC.
    expect(selection.startedAfter).toBe("2026-01-01T15:00:00.000Z");
    expect(selection.startedBefore).toBe("2026-01-03T15:00:00.000Z");
  });

  it("drops the whole range rather than half of it when a day does not parse", () => {
    // A restored filter can hold a day this build cannot resolve, and half a range narrows the list
    // while both controls still show dates. `docs/app-workspace.md` §Workspace sidebar states which
    // resolution the composition root owes the reader; this case names the outcome.
    const selection = selectionOf(
      { text: "", kind: "any", startDateRange: { firstDay: "not-a-day", lastDay: "2026-01-03" } },
      hostId,
      "UTC",
    );

    expect(selection.startedAfter).toBeUndefined();
    expect(selection.startedBefore).toBeUndefined();
  });

  it("resolves a local day in a zone that is west of UTC", () => {
    expect(startOfDay("2026-01-02", "America/New_York")).toBe("2026-01-02T05:00:00.000Z");
  });

  it("reads a range whose ends are the wrong way round as the span between them", () => {
    // A reader can type the later day first, and a restored filter can hold that pair. Read
    // literally it would send a window ending before it starts, which lists nothing for a range the
    // reader did fill in. The days are stated outright rather than compared with the forward range,
    // so a `selectionOf` that read both the same wrong way could not satisfy both cases.
    const reversed = selectionOf(
      { text: "", kind: "any", startDateRange: { firstDay: "2026-01-03", lastDay: "2026-01-02" } },
      hostId,
      "UTC",
    );

    expect(reversed.startedAfter).toBe("2026-01-02T00:00:00.000Z");
    expect(reversed.startedBefore).toBe("2026-01-04T00:00:00.000Z");
  });
});

describe("an answer that names another question", () => {
  it("is dropped rather than applied to the criteria in flight", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface puts `queryId` in the response envelope so a
    // reply can be matched to the request that asked for it. A page carrying another identity is not
    // this mode's page, and applying it would attribute rows to a query that never produced them.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    control.pending[0]!.resolve({ queryId: "some-other-query", items: [row("not-mine")] });
    await Promise.resolve();
    await Promise.resolve();

    expect(queries.states().index).toMatchObject({ kind: "loading", rows: [] });
  });
});

/** A request function whose answers the test releases one at a time. */
function controlled() {
  const calls: { queryId: string; cursor?: string; selection: unknown }[] = [];
  const pending: { resolve: (page: { queryId: string; items: SessionQueryRow[]; nextCursor?: string }) => void;
    reject: (error: Error) => void }[] = [];
  return {
    calls,
    pending,
    request(input: { queryId: string; cursor?: string; selection: unknown }) {
      calls.push(input);
      return new Promise<{ queryId: string; items: SessionQueryRow[]; nextCursor?: string }>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    },
  };
}

describe("the sidebar's session queries", () => {
  it("keeps a separate page per mode", async () => {
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    void queries.first("session-search", { text: "parser", kind: "any" });
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a")] });
    control.pending[1]!.resolve({ queryId: control.calls[1]!.queryId, items: [row("run-b")] });
    await Promise.resolve();
    await Promise.resolve();

    // One mode's answer replaces only that mode's rows: they are separate queries, so a search
    // result must not become the Index page.
    expect(control.calls).toHaveLength(2);
    expect(queries.states().index).toMatchObject({ kind: "ready", rows: [{ executionId: "run-a" }] });
    expect(queries.states()["session-search"]).toMatchObject({ kind: "ready", rows: [{ executionId: "run-b" }] });
  });

  it("drops an answer for a query that has since been replaced", async () => {
    // A slow answer for old text must not replace the rows for the current text: the reader would
    // see results for a query they already replaced.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("session-search", { text: "old", kind: "any" });
    void queries.first("session-search", { text: "new", kind: "any" });
    control.pending[1]!.resolve({ queryId: control.calls[1]!.queryId, items: [row("new-run")] });
    await Promise.resolve();
    await Promise.resolve();
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("old-run")] });
    await Promise.resolve();
    await Promise.resolve();

    expect(queries.states()["session-search"]).toMatchObject({ rows: [{ executionId: "new-run" }] });
  });

  it("keeps the rows already shown when a continuation fails", async () => {
    // `docs/app-experience.md` §Sidebar: "Keep existing rows on a continuation failure and offer
    // retry." Emptying the list would lose the sessions the reader can still open.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a")], nextCursor: "cursor-1" });
    await Promise.resolve();
    await Promise.resolve();
    expect(queries.states().index).toMatchObject({ kind: "partial", nextCursor: "cursor-1" });

    void queries.earlier("index");
    control.pending[1]!.reject(new Error("the host closed the connection"));
    await Promise.resolve();
    await Promise.resolve();

    expect(queries.states().index).toMatchObject({ kind: "failed", rows: [{ executionId: "run-a" }] });
  });

  it("reports a host that cannot answer as unavailable rather than as an empty list", async () => {
    // An empty list is a claim that there are no sessions; a client that was refused cannot make
    // that claim.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    control.pending[0]!.reject(new Error("workspace_queries_unavailable"));
    await Promise.resolve();
    await Promise.resolve();

    expect(queries.states().index).toEqual({ kind: "unavailable", reason: "workspace_queries_unavailable" });
  });

  it("does not repeat a question a mode already answers", async () => {
    // Switching modes back and forth must not reload a list that has not changed.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a")] });
    await Promise.resolve();
    await Promise.resolve();
    void queries.first("index", { text: "", kind: "any" });
    await Promise.resolve();

    expect(control.calls).toHaveLength(1);
  });

  it("asks the Index question unfiltered, whatever the Find a session criteria say", async () => {
    // `docs/app-workspace.md` §Workspace sidebar: "Changing search text, type or date restarts only
    // Find a session" — so the Index page is one query whose criteria cannot change, and the mode's
    // identity is a constant. Passing the search criteria to it would narrow the Index list to what
    // the reader typed in the other mode, and the two would disagree the moment the key said
    // "unfiltered" while the selection asked for a date range.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "parser", kind: "chat", startDateRange: { firstDay: "2026-01-02", lastDay: "2026-01-03" } });
    expect(control.calls[0]!.selection).toEqual({ hostIds: [hostId] });

    // The Find a session query with the same criteria does carry them.
    void queries.first("session-search", { text: "parser", kind: "chat", startDateRange: { firstDay: "2026-01-02", lastDay: "2026-01-03" } });
    expect(control.calls[1]!.selection).toEqual({
      hostIds: [hostId], roles: ["fork"], direction: "release_task",
      startedAfter: "2026-01-02T00:00:00.000Z", startedBefore: "2026-01-04T00:00:00.000Z",
    });

    // And asking the Index again with other criteria is the same question, so it is not re-asked.
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a")] });
    await Promise.resolve();
    await Promise.resolve();
    await queries.first("index", { text: "", kind: "any" });
    expect(control.calls).toHaveLength(2);
  });

  it("does not add a row a page repeats", async () => {
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a")], nextCursor: "cursor-1" });
    await Promise.resolve();
    await Promise.resolve();
    void queries.earlier("index");
    control.pending[1]!.resolve({ queryId: control.calls[1]!.queryId, items: [row("run-a"), row("run-b")] });
    await Promise.resolve();
    await Promise.resolve();

    expect(queries.states().index).toMatchObject({ kind: "ready", rows: [{ executionId: "run-a" }, { executionId: "run-b" }] });
  });

  it("replaces the rows when the criteria change, and merges only a continuation", async () => {
    // `docs/app-workspace.md` §Workspace sidebar: "Apply each response only to the mode and criteria
    // that requested it; do not reuse a cursor from a superseded query." `docs/views/global-search.md`
    // §Query identity states the client half of the same rule: "Committing terms or changing a filter
    // starts a new query, clears the previous result list and continuation, and shows loading.
    // Loading another page of the same query leaves its confirmed hits visible."
    //
    // So there are two cases, and keeping the previous rows in both of them is how a narrowed list
    // ends up holding rows the new criteria exclude: the reader narrows by date, the older page's
    // sessions stay above the narrowed ones, and the list reports a filter that did not apply.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("session-search", { text: "", kind: "any" });
    control.pending[0]!.resolve({ queryId: control.calls[0]!.queryId, items: [row("run-a"), row("run-b")], nextCursor: "cursor-1" });
    await Promise.resolve();
    await Promise.resolve();

    // A continuation of the same query keeps what is shown...
    void queries.earlier("session-search");
    control.pending[1]!.resolve({ queryId: control.calls[1]!.queryId, items: [row("run-c")] });
    await Promise.resolve();
    await Promise.resolve();
    expect(queries.states()["session-search"]).toMatchObject({
      kind: "ready", rows: [{ executionId: "run-a" }, { executionId: "run-b" }, { executionId: "run-c" }],
    });

    // ...and a changed criterion does not. The rows for the old criteria are not this query's rows.
    void queries.first("session-search", { text: "", kind: "any", startDateRange: { firstDay: "2026-01-02", lastDay: "2026-01-02" } });
    control.pending[2]!.resolve({ queryId: control.calls[2]!.queryId, items: [row("run-a")] });
    await Promise.resolve();
    await Promise.resolve();
    expect(queries.states()["session-search"]).toMatchObject({ kind: "ready", rows: [{ executionId: "run-a" }] });

    // The new page has no continuation of its own, so the old cursor is gone with the old rows:
    // a continuation would otherwise ask the host to resume a selection this mode no longer makes.
    void queries.earlier("session-search");
    expect(control.calls).toHaveLength(3);
  });
});

describe("a continuation's identity", () => {
  it("continues the query its cursor was issued for rather than minting a new one", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface: a cursor is bound to "principal, policy
    // revision, host, kind and canonical selection" and its page is answered under that query. The
    // host echoes the query the cursor belongs to, so a continuation sent under a fresh identity is
    // an answer to a question this mode is not asking — and the reply check, which is what keeps a
    // superseded page from replacing the current rows, drops it. The reader presses Show earlier and
    // nothing arrives.
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("index", { text: "", kind: "any" });
    const first = control.calls[0]!.queryId;
    control.pending[0]!.resolve({ queryId: first, items: [row("run-a")], nextCursor: "cursor-1" });
    await Promise.resolve();
    await Promise.resolve();

    void queries.earlier("index");
    expect(control.calls[1]!.queryId, "the continuation asked under a different query").toBe(first);
    // The host answers a continuation under the query the cursor belongs to.
    control.pending[1]!.resolve({ queryId: first, items: [row("run-b")] });
    await Promise.resolve();
    await Promise.resolve();
    expect(queries.states().index).toMatchObject({
      kind: "ready", rows: [{ executionId: "run-a" }, { executionId: "run-b" }],
    });
  });

  it("asks a changed criterion under a new identity, so it is not the old query's continuation", async () => {
    const control = controlled();
    const queries = new SessionQueries({ hostId, timeZone: "UTC", request: control.request });

    void queries.first("session-search", { text: "old", kind: "any" });
    const first = control.calls[0]!.queryId;
    control.pending[0]!.resolve({ queryId: first, items: [row("run-a")], nextCursor: "cursor-1" });
    await Promise.resolve();
    await Promise.resolve();

    void queries.first("session-search", { text: "new", kind: "any" });
    expect(control.calls[1]!.queryId, "the new criteria reused the old query identity").not.toBe(first);
  });
});
