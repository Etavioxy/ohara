import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { SessionQueries } from "../../../app/link/session-query.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { emptyWorkspace, type SessionFilter, type WorkspaceSnapshot } from "../../../app/link/workspace.js";
import { viewInputs } from "../../support/view-inputs.js";

/**
 * What each of the three sidebar modes puts on screen.
 *
 * `docs/app-experience.md` §Find a session owns what matches, how the three filters combine and why a
 * row carries its source as detail; §Session archive owns the two lists and the action each offers. The
 * cases below name the rule each one exercises.
 */
const hostId = "host-1";

async function sidebarOf(options: {
  mode?: "index" | "session-search" | "recent";
  filter?: SessionFilter;
  sessionList?: "default" | "archived";
  rows: unknown[];
  sessionArchive?: { hostId: string; executionId: string; archived: boolean; displayName?: string }[];
  recent?: WorkspaceSnapshot["recent"];
  unreadable?: string[];
}) {
  const queries = new SessionQueries({
    hostId,
    timeZone: "UTC",
    // The reply echoes the identity it was asked with: `docs/host-connection-protocol.md` §HTTP
    // surface puts `queryId` in the response envelope, and a page that named another question would
    // be dropped rather than applied.
    request: async (input) => ({ queryId: input.queryId, items: options.rows as never }),
  });
  const mode = options.mode ?? "session-search";
  const filter = options.filter ?? { text: "", kind: "any" };
  const base = emptyWorkspace("profile");
  const workspace: WorkspaceSnapshot = {
    ...base,
    windows: base.windows.map((window) => ({ ...window, sidebarMode: mode, sessionFilter: filter })),
    ...(options.sessionArchive === undefined ? {} : { sessionArchive: options.sessionArchive }),
    ...(options.recent === undefined ? {} : { recent: options.recent }),
  };
  await queries.first(mode === "recent" ? "index" : mode, filter);
  return deriveViewModel(new InMemoryProjectionStore().state(), viewInputs({
    workspace,
    hostId,
    sessionQueries: queries.states(),
    sessionList: options.sessionList ?? "default",
    ...(options.unreadable === undefined ? {} : { unreadable: new Set(options.unreadable) }),
  })).sidebar;
}

describe("the sidebar's three modes", () => {
  it("lists what passes the type and date filters when no text is given", async () => {
    // "choose **Chat only** or browse by date without entering text": with no text there is nothing to
    // mark, and requiring visible text would make the mode ignore its own selector.
    const rows = [
      { executionId: "run", role: "main" },
      { executionId: "chat", role: "fork", parentId: "run", direction: "release_task" },
      { executionId: "task", role: "fork", parentId: "run", direction: "retain_task" },
    ];

    expect((await sidebarOf({ rows, filter: { text: "", kind: "any" } })).matches.map((row) => row.id))
      .toEqual(["session-chat", "session-run", "session-task"]);
    expect((await sidebarOf({ rows, filter: { text: "", kind: "chat" } })).matches.map((row) => row.id))
      .toEqual(["session-chat"]);
  });

  it("marks the text a row shows, and lists nothing it cannot show", async () => {
    const rows = [
      { executionId: "named", role: "main", firstTaskSummary: "Refactor the parser" },
      { executionId: "other", role: "main", firstTaskSummary: "Something else" },
    ];

    const marks = (await sidebarOf({ rows, filter: { text: "refactor", kind: "any" } })).matches;

    expect(marks.map((row) => row.id)).toEqual(["session-named"]);
    expect(marks[0]?.marks).toEqual([{ field: "label", start: 0, end: 8 }]);
  });

  it("shows a match in the stored summary as detail, because the row does not show it", async () => {
    // "a match can fall in a field the row does not otherwise show — that field is then shown as detail
    // and marked there". A named session shows only its name, so its summary is that field.
    const rows = [{
      executionId: "named",
      role: "main",
      firstTaskSummary: "Refactor the parser",
      // A name of its own, which the archive row supplies.
    }];

    const { matches } = await sidebarOf({
      rows,
      filter: { text: "parser", kind: "any" },
      sessionArchive: [{ hostId, executionId: "named", archived: false, displayName: "Index work" }],
    });

    expect(matches.map((row) => [row.id, row.label, row.detail])).toEqual([["session-named", "Index work", "Refactor the parser"]]);
    expect(matches[0]?.marks).toEqual([{ field: "detail", start: 13, end: 19 }]);
  });

  it("carries a flat row's source as detail beside the title", async () => {
    // "A Fork or Chat row therefore carries its source as a secondary detail beside the title rather
    // than under a group heading."
    const rows = [
      { executionId: "run", role: "main", firstTaskSummary: "Source run" },
      { executionId: "chat", role: "fork", parentId: "run", direction: "release_task", firstTaskSummary: "Chat" },
    ];

    const { matches } = await sidebarOf({ rows, filter: { text: "", kind: "any" } });

    // The source it points at is named, and the source's own row is not given a detail about itself.
    expect(matches.find((row) => row.id === "session-chat")?.detail).toBe("Source run");
    expect(matches.find((row) => row.id === "session-run")?.detail).toBeUndefined();
  });

  it("says which list a row is in, so the archived list offers the opposite action", async () => {
    // Archived Sessions holds sessions the default list omits, and the row that appears there is the one
    // that restores. A row that read `archived` off the list being built would offer Archive on a
    // session that is already archived.
    const rows = [{ executionId: "put-away", role: "main", firstTaskSummary: "Archived task" }];
    const sessionArchive = [{ hostId, executionId: "put-away", archived: true }];

    const archived = await sidebarOf({ rows, sessionArchive, sessionList: "archived" });
    const group = archived.matches[0];

    expect(group?.archived).toBe(true);
    expect((await sidebarOf({ rows, sessionArchive, sessionList: "default" })).matches).toEqual([]);
  });

  it("orders Recent by this device's last explicit open, and keeps no archive action", async () => {
    // "It is ordered by the user's last explicit successful open, not host activity... offers no archive
    // action: it answers what this reader touched, not what a session is."
    const recent = [
      { hostId, kind: "session" as const, targetId: "older", open: { hostId, kind: "run" as const, target: {}, viewState: {} }, openedAt: "2026-01-02T09:00:00.000Z" },
      { hostId, kind: "probe" as const, targetId: "newer", open: { hostId, kind: "probe" as const, target: {}, viewState: {} }, openedAt: "2026-01-02T11:00:00.000Z" },
    ];

    const { recent: rows } = await sidebarOf({ mode: "recent", rows: [], recent });

    expect(rows.map((row) => row.open.kind)).toEqual(["probe", "run"]);
    // The shape itself refuses an archive action: a Recent row is a sidebar entry, not a session entry.
    expect(rows[0]).not.toHaveProperty("sessionKey");
  });

  it("drops a Recent entry the host refused to read", async () => {
    // The sidebar entry is the reader's own record, but the object it names is the host's, and a read
    // the host refused is this client's only evidence that the target is no longer readable. The row
    // is dropped rather than offered, because pressing it would fail after the fact.
    const recent = [
      { hostId, kind: "probe" as const, targetId: "gone", open: { hostId, kind: "probe" as const, target: { recordRef: "ohara://probe/gone" }, viewState: {} }, openedAt: "2026-01-02T11:00:00.000Z" },
      { hostId, kind: "probe" as const, targetId: "here", open: { hostId, kind: "probe" as const, target: { recordRef: "ohara://probe/here" }, viewState: {} }, openedAt: "2026-01-02T10:00:00.000Z" },
    ];

    const { recent: rows } = await sidebarOf({ mode: "recent", rows: [], recent, unreadable: ["ohara://probe/gone"] });

    expect(rows.map((row) => row.id)).toEqual(["recent-probe-here"]);
  });

  it("omits a session the reader archived from Recent", async () => {
    // `docs/app-experience.md` §Recent: "Archived sessions are omitted from the default Recent list."
    // The archive is the reader putting a session out of the default list, and a Recent row would put
    // it back by another door. Probe and Memory entries are not sessions and stay.
    const recent = [
      { hostId, kind: "session" as const, targetId: "put-away", open: { hostId, kind: "run" as const, target: {}, viewState: {} }, openedAt: "2026-01-02T11:00:00.000Z" },
      { hostId, kind: "probe" as const, targetId: "p-1", open: { hostId, kind: "probe" as const, target: {}, viewState: {} }, openedAt: "2026-01-02T10:00:00.000Z" },
    ];
    const sessionArchive = [{ hostId, executionId: "put-away", archived: true }];

    const { recent: rows } = await sidebarOf({ mode: "recent", rows: [], recent, sessionArchive });

    expect(rows.map((row) => row.open.kind)).toEqual(["probe"]);
  });
});
