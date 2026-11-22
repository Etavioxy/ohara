import { describe, expect, it } from "vitest";
import { attentionOf, trayEntries } from "../../../desktop/src/tray.js";

/**
 * `docs/desktop-app.md` §System tray.
 *
 * The rules with teeth are about restraint. The tray is "a shortcut surface … not a second
 * application and not a dashboard", and monitoring is "deliberately small: connection state and
 * one attention indicator". Every one of those is a rule about what the tray does *not* show,
 * so they are what the tests check.
 */
describe("trayEntries", () => {
  const connection = { origin: "http://127.0.0.1:39271", state: "connected" };

  it("offers the entries the contract lists, in its order", () => {
    const entries = trayEntries({ connection, attention: undefined, recent: [] });

    // The separators in the contract's diagram are structure, not entries: they divide the
    // shortcuts from the monitoring rows and the quit action.
    expect(entries.map((entry) => entry.kind)).toEqual([
      "open",
      "recent",
      "new-run",
      "connection",
      "quit",
    ]);
  });

  it("adds no action the window lacks", () => {
    // "The shortcut entries mirror actions the window already offers; the tray adds no action
    // the window lacks." A tray-only action would be a capability reachable by a route no
    // renderer test covers.
    const windowActions = new Set(["open", "recent", "new-run", "quit"]);
    const actions = trayEntries({ connection, attention: undefined, recent: [] })
      .filter((entry) => entry.kind !== "connection")
      .map((entry) => entry.kind);

    expect(actions.every((kind) => windowActions.has(kind))).toBe(true);
  });

  it("shows recent sessions in the order the window lists them", () => {
    const recent = [{ sessionId: "a", title: "First" }, { sessionId: "b", title: "Second" }];
    const entries = trayEntries({ connection, attention: undefined, recent });
    const recentRow = entries.find((entry) => entry.kind === "recent");

    expect(recentRow?.kind === "recent" && recentRow.sessions).toEqual(recent);
  });

  it("shows no attention row when nothing needs the user", () => {
    expect(trayEntries({ connection, attention: undefined, recent: [] }).some((e) => e.kind === "attention")).toBe(
      false,
    );
  });

  it("shows attention naming the session, not a count", () => {
    // "The attention indicator appears only when a session is waiting for input or a control
    // failed, and it names the session rather than counting."
    const entries = trayEntries({
      connection,
      attention: { sessionId: "session-7", title: "Daily plan", reason: "waiting" },
      recent: [],
    });
    const row = entries.find((entry) => entry.kind === "attention");

    expect(row?.kind === "attention" && row.session.title).toBe("Daily plan");
    expect(JSON.stringify(row)).not.toMatch(/\b\d+ (session|execution)s?\b/);
  });

  it("reports no counts, totals or percentages", () => {
    // "The tray does not report execution counts, usage totals or progress percentages — those
    // belong to the window, where there is room to read them."
    //
    // The defect is a *number*, not the word for one: searching the serialized rows for
    // "count" or "percent" passed while a row could still carry `{ executions: 3 }`. So the check
    // is that no numeric value appears outside the two places a number is legitimate — the
    // scenario identifier in a session id, and nothing else.
    const entries = trayEntries({
      connection,
      attention: { sessionId: "s1", title: "Daily plan", reason: "failed" },
      recent: [{ sessionId: "a1", title: "First" }],
    });
    const numbers: unknown[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "number") numbers.push(value);
      else if (Array.isArray(value)) for (const item of value) walk(item);
      else if (value !== null && typeof value === "object") for (const item of Object.values(value)) walk(item);
    };
    walk(entries);

    expect(numbers).toEqual([]);
  });

  it("keeps the connection row read-only", () => {
    // "Connection — host origin and connection state, read-only."
    const row = trayEntries({ connection, attention: undefined, recent: [] }).find((e) => e.kind === "connection");

    expect(row?.kind === "connection" && row.origin).toBe("http://127.0.0.1:39271");
    expect(row?.kind === "connection" && row.readOnly).toBe(true);
  });
});

describe("attentionOf", () => {
  it("reports nothing when every session is working", () => {
    expect(attentionOf([{ sessionId: "a", title: "A", state: "running" }])).toBeUndefined();
  });

  it("names the waiting session", () => {
    expect(attentionOf([{ sessionId: "a", title: "A", state: "waiting" }])).toEqual({
      sessionId: "a",
      title: "A",
      reason: "waiting",
    });
  });

  it("reports a failed control ahead of a waiting session", () => {
    // A failed control is the state the user cannot recover by typing: it needs an action, so
    // it is what the single indicator should name when both are true.
    expect(
      attentionOf([
        { sessionId: "a", title: "A", state: "waiting" },
        { sessionId: "b", title: "B", state: "control-failed" },
      ]),
    ).toEqual({ sessionId: "b", title: "B", reason: "failed" });
  });

  it("names one session rather than counting several", () => {
    // Naming the first one, not summarising both: a count says something happened without saying
    // which thing, which is the failure the contract's "names the session rather than counting"
    // rules out.
    const attention = attentionOf([
      { sessionId: "a", title: "A", state: "waiting" },
      { sessionId: "b", title: "B", state: "waiting" },
    ]);

    expect(attention).toEqual({ sessionId: "a", title: "A", reason: "waiting" });
    // No number anywhere, in any form — a count is as easy to write as `"2"` as it is as `2`.
    expect(JSON.stringify(attention)).not.toMatch(/\d/);
  });
});
