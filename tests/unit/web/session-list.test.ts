import { describe, expect, it } from "vitest";
import { groupSessions, sessionListOf } from "../../../app/link/session-list.js";

/**
 * `docs/app-experience.md` §Navigation: "The session list offers **Archive** on a session and an
 * **Archived Sessions** entry for finding and restoring archived items. The default list and
 * Home's recent session list omit archived entries."
 *
 * The list is a combination, not a store: the sessions come from the execution projection the
 * observation socket already carries, and the archive flag comes from the workspace's own
 * `sessionArchive` — `docs/run-lifecycle.md` §Session naming and archive says archiving writes
 * "no host record", so the flag belongs to the device and the sessions belong to the host.
 */
describe("sessionListOf", () => {
  const host = "host-1";
  const executions = [
    { id: "exec-a", role: "main" as const, generation: "1", state: "running" as const, revision: 1 },
    { id: "exec-b", role: "main" as const, generation: "1", state: "stopped" as const, revision: 2 },
  ];

  it("lists every session when nothing is archived", () => {
    const list = sessionListOf({ hostId: host, executions, archive: [] });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["exec-a", "exec-b"]);
    expect(list.archived).toEqual([]);
  });

  it("omits an archived session from the default list", () => {
    // "The default list and Home's recent session list omit archived entries."
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: host, executionId: "exec-b", archived: true }],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["exec-a"]);
    expect(list.archived.map((entry) => entry.executionId)).toEqual(["exec-b"]);
  });

  it("keeps an archived session's tabs open, because archiving is not closing", () => {
    // `docs/run-lifecycle.md`: "Archiving an open session leaves its tabs open." The list is a
    // view of sessions; nothing here may reach the workspace's views.
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: host, executionId: "exec-b", archived: true }],
    });

    // The archived row still names a session that can be opened; nothing about the row says the
    // session is closed, because archiving is not closing.
    expect(list.archived[0]).toMatchObject({ hostId: host, executionId: "exec-b" });
    expect(list.archived[0]?.name.length).toBeGreaterThan(0);
  });

  it("returns an entry to the default list on restore", () => {
    // "Restore to Session List makes the entry visible in the default list again without opening a
    // tab": the flag flips and nothing else happens.
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: host, executionId: "exec-b", archived: false }],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["exec-a", "exec-b"]);
    expect(list.archived).toEqual([]);
  });

  it("ignores an archive row for a session this host does not have", () => {
    // The archive is device state and outlives a host's records. A row naming an execution the
    // projection has never seen must not invent a session — it would appear in Archived Sessions
    // and could never be opened.
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: host, executionId: "exec-gone", archived: true }],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["exec-a", "exec-b"]);
    expect(list.archived).toEqual([]);
  });

  it("ignores an archive row for a different host", () => {
    // `WorkspaceSessionKey` is host plus execution: two hosts can issue the same execution id, and
    // a row from one must not hide the other's session.
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: "host-2", executionId: "exec-a", archived: true }],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["exec-a", "exec-b"]);
  });

  it("uses the name the user gave", () => {
    const list = sessionListOf({
      hostId: host,
      executions,
      archive: [{ hostId: host, executionId: "exec-b", archived: true, displayName: "Refactor the parser" }],
    });

    expect(list.archived[0]?.name).toBe("Refactor the parser");
  });

  it("names an unnamed session by its start time and opening task", () => {
    // `docs/run-lifecycle.md` §Session naming and archive: "An unnamed session is displayed by its
    // start time and first task summary." Both, in that order: several runs can open with the same
    // task and several can start in the same minute.
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "exec-a", role: "main", state: "running", startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Name the parser" },
      ],
      archive: [],
    });

    expect(list.default[0]?.name).toBe("2026-01-02T09:00:00.000Z · Name the parser");
  });

  it("never shows the identity, which changes on every run", () => {
    // The identity is an opaque UUID. Showing it made the row unreadable and the screen unstable:
    // two runs of one scenario produced different text, so no baseline could compare them.
    const list = sessionListOf({
      hostId: host,
      executions: [{ id: "a616ef13-a6be-4263-ae2a-26460522eabc", role: "main", state: "running" }],
      archive: [],
    });

    expect(list.default[0]?.name).not.toContain("a616ef13");
    expect(list.default[0]?.name).toBe("Unnamed session");
  });

  it("shows the start alone when there is no opening task", () => {
    // A run started without a prompt still has a time, and inventing a task for it would be a
    // claim about what the user asked for.
    const list = sessionListOf({
      hostId: host,
      executions: [{ id: "exec-a", role: "main", state: "running", startedAt: "2026-01-02T09:00:00.000Z" }],
      archive: [],
    });

    expect(list.default[0]?.name).toBe("2026-01-02T09:00:00.000Z");
  });

  it("carries each session's state, so the list can show what a row is doing", () => {
    // The rows already carry a state; a list that dropped it would make every session look alike
    // until the user opened it.
    const list = sessionListOf({ hostId: host, executions, archive: [] });

    expect(list.default.map((entry) => entry.state)).toEqual(["running", "stopped"]);
  });
});

describe("ordering and grouping", () => {
  const host = "host-1";
  const row = (over: Partial<Parameters<typeof sessionListOf>[0]["executions"][number]> & { id: string }) => ({
    role: "main" as const, state: "stopped" as const, ...over,
  });

  it("orders by start time descending with identity breaking the tie", () => {
    // `docs/app-experience.md` §Sidebar: "Sort sessions by start time descending with stable
    // identity as the tie-breaker. Execution state is a row label, not a sort key." Two sessions
    // accepted in the same millisecond must not swap places between renders.
    const list = sessionListOf({
      hostId: host,
      executions: [
        row({ id: "b", startedAt: "2026-01-02T09:00:00.000Z" }),
        row({ id: "a", startedAt: "2026-01-02T09:00:00.000Z" }),
        row({ id: "newer", startedAt: "2026-01-02T10:00:00.000Z", state: "running" }),
      ],
      archive: [],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["newer", "a", "b"]);
  });

  it("puts a session with no start time last rather than first", () => {
    // Its position is unknown. Sorting it first would present the oldest sessions as the newest.
    const list = sessionListOf({
      hostId: host,
      executions: [row({ id: "undated" }), row({ id: "dated", startedAt: "2026-01-02T09:00:00.000Z" })],
      archive: [],
    });

    expect(list.default.map((entry) => entry.executionId)).toEqual(["dated", "undated"]);
  });

  it("reads a released Fork as a chat and a retaining one as a fork", () => {
    // `docs/run-lifecycle.md` §Fork direction on the record: "The direction a Fork was started with
    // is recorded on its execution row... The application decides what counts as a conversation
    // from this recorded direction". A Fork whose direction is unknown is neither.
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "run", role: "main", state: "stopped", startedAt: "2026-01-02T09:00:00.000Z" },
        { id: "chat", role: "fork", state: "stopped", direction: "release_task", startedAt: "2026-01-02T10:00:00.000Z" },
        { id: "task", role: "fork", state: "stopped", direction: "retain_task", startedAt: "2026-01-02T11:00:00.000Z" },
        { id: "unknown", role: "fork", state: "stopped", startedAt: "2026-01-02T12:00:00.000Z" },
      ],
      archive: [],
    });

    expect(list.default.map((entry) => [entry.executionId, entry.kind])).toEqual([
      ["unknown", "fork"], ["task", "fork"], ["chat", "chat"], ["run", "run"],
    ]);
  });

  it("groups forks and chats under their source Run", () => {
    // "Forks and Chats nest under their actual source Run."
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "run", role: "main", state: "stopped", startedAt: "2026-01-02T09:00:00.000Z" },
        { id: "chat", role: "fork", parentId: "run", state: "stopped", direction: "release_task", startedAt: "2026-01-02T10:00:00.000Z" },
        { id: "task", role: "fork", parentId: "run", state: "stopped", direction: "retain_task", startedAt: "2026-01-02T11:00:00.000Z" },
      ],
      archive: [],
    });

    const groups = groupSessions(list.default);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.id).toBe("run");
    expect(groups[0]?.source).toMatchObject({ executionId: "run" });
    expect(groups[0]?.forks.map((entry) => entry.executionId)).toEqual(["task", "chat"]);
  });

  it("keeps a fork whose source is outside the page under a heading that opens nothing", () => {
    // "If the source is readable but outside the current list, show a non-opening source heading
    // without restoring a closed or archived session."
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "chat", role: "fork", parentId: "run", state: "stopped", direction: "release_task", startedAt: "2026-01-02T10:00:00.000Z" },
      ],
      archive: [],
    });
    const earlier = sessionListOf({
      hostId: host,
      executions: [{ id: "run", role: "main", state: "stopped", startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Earlier page run" }],
      archive: [],
    });

    const groups = groupSessions(list.default, earlier.default);
    expect(groups).toHaveLength(1);
    // The source is named from the page already loaded, and the group has no source row to open.
    expect(groups[0]?.source).toEqual({ label: "2026-01-02T09:00:00.000Z · Earlier page run" });
    expect(groups[0]?.forks.map((entry) => entry.executionId)).toEqual(["chat"]);
  });

  it("does not disclose a source it cannot read", () => {
    // "...if the source is unreadable, show the authorized Fork or Chat independently without
    // disclosing the source." The heading is what the reader sees, so it names no source — the
    // row's own `parentId` stays on the row, because nesting a fork needs it and it is not shown.
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "chat", role: "fork", parentId: "secret-run", state: "stopped", direction: "release_task", startedAt: "2026-01-02T10:00:00.000Z" },
      ],
      archive: [],
    });

    const groups = groupSessions(list.default);
    expect(groups[0]?.source).toEqual({ label: "Source not in this list" });
    expect(groups[0]?.forks[0]?.name).not.toContain("secret-run");
  });

  it("keeps a group's position when a continuation adds its source row", () => {
    // "If a continuation adds the original Run row to an existing source-only group, keep that
    // group's position for the current list." Otherwise the rows the reader is looking at move.
    const firstPage = sessionListOf({
      hostId: host,
      executions: [
        { id: "newer-run", role: "main", state: "stopped", startedAt: "2026-01-02T12:00:00.000Z" },
        { id: "chat", role: "fork", parentId: "older-run", state: "stopped", direction: "release_task", startedAt: "2026-01-02T11:00:00.000Z" },
      ],
      archive: [],
    });
    const heading = groupSessions(firstPage.default);
    expect(heading.map((group) => group.id)).toEqual(["newer-run", "older-run"]);

    const secondPage = sessionListOf({
      hostId: host,
      executions: [
        { id: "newer-run", role: "main", state: "stopped", startedAt: "2026-01-02T12:00:00.000Z" },
        { id: "chat", role: "fork", parentId: "older-run", state: "stopped", direction: "release_task", startedAt: "2026-01-02T11:00:00.000Z" },
        { id: "older-run", role: "main", state: "stopped", startedAt: "2026-01-02T08:00:00.000Z" },
      ],
      archive: [],
    });

    const groups = groupSessions(secondPage.default, [], heading.map((group) => group.id));
    // The older run's own row sorts last by start time, but its group keeps the place the heading
    // already held.
    expect(groups.map((group) => group.id)).toEqual(["newer-run", "older-run"]);
    expect(groups[1]?.source).toMatchObject({ executionId: "older-run" });
  });

  it("does not list a child invocation as a session", () => {
    // `docs/run-lifecycle.md` §Run Orchestration makes a child an invocation of a Run, not a
    // session beside it.
    const list = sessionListOf({
      hostId: host,
      executions: [
        { id: "run", role: "main", state: "stopped", startedAt: "2026-01-02T09:00:00.000Z" },
        { id: "child", role: "child", parentId: "run", state: "stopped", startedAt: "2026-01-02T09:30:00.000Z" },
      ],
      archive: [],
    });

    const groups = groupSessions(list.default);
    expect(groups.flatMap((group) => group.forks.map((entry) => entry.executionId))).not.toContain("child");
  });
});

describe("a row says which list it belongs to", () => {
  it("carries the archived flag on the row itself, in both lists", () => {
    // `docs/app-experience.md` §Session archive: "The session list offers **Archive** on a session and
    // an **Archived Sessions** entry for finding and restoring archived items." A row in Archived
    // Sessions offers Restore and one in the default list offers Archive, so the row — not the list it
    // was read from — has to say which it is.
    const list = sessionListOf({
      hostId: "host-1",
      executions: [
        { id: "kept", role: "main", state: "stopped", startedAt: "2026-01-02T09:00:00.000Z" },
        { id: "put-away", role: "main", state: "stopped", startedAt: "2026-01-02T08:00:00.000Z" },
      ],
      archive: [{ hostId: "host-1", executionId: "put-away", archived: true }],
    });

    expect(list.default.map((row) => [row.executionId, row.archived])).toEqual([["kept", false]]);
    expect(list.archived.map((row) => [row.executionId, row.archived])).toEqual([["put-away", true]]);
  });

  it("keeps the opening task on the row, which Find a session searches", () => {
    // "Text matches name, title or stored summary, not message body or tool output." The summary is the
    // third of those, and it is not on screen for a session that has a name of its own.
    const list = sessionListOf({
      hostId: "host-1",
      executions: [{ id: "e1", role: "main", state: "stopped", firstTaskSummary: "Name the parser" }],
      archive: [],
    });

    expect(list.default[0]?.firstTaskSummary).toBe("Name the parser");
  });
});
