import { describe, expect, it } from "vitest";
import { sessionListOf } from "../../../app/link/session-list.js";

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
