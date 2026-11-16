import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { DiagnosticStore } from "../../../src/storage/diagnostics.js";

const roots: string[] = [];

async function open(): Promise<{ store: ExecutionStore; diagnostics: DiagnosticStore }> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-diagnostics-"));
  roots.push(dir);
  const store = await ExecutionStore.open(dir);
  return { store, diagnostics: new DiagnosticStore(store) };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/storage.md` §Diagnostic records: an entry carries `at`, `source`, `level`,
 * a stable `code`, a human `message`, a `context` of identifiers and counts, and an
 * optional `traceId`; a trace gives the operation's start, end and `outcome`; "A
 * trace that never ends is `abandoned` rather than `completed`."
 *
 * The `abandoned` rule is the one worth writing first, because the tempting
 * implementation — a trace that is `completed` unless something explicitly fails —
 * reports exactly the wrong thing for a process that died.
 */
describe("the diagnostic store", () => {
  it("keeps an entry's fields and nothing else", async () => {
    const { store, diagnostics } = await open();

    diagnostics.record({
      entryId: "e1",
      at: "2026-01-02T09:00:00.000Z",
      source: "host",
      level: "error",
      code: "record_read_failed",
      message: "The record could not be read.",
      context: { recordId: "r1", attempt: 2 },
    });

    const [entry] = diagnostics.entries();
    expect(entry).toEqual({
      entryId: "e1",
      at: "2026-01-02T09:00:00.000Z",
      source: "host",
      level: "error",
      code: "record_read_failed",
      message: "The record could not be read.",
      context: { recordId: "r1", attempt: 2 },
    });
  });

  it("reports a trace with no end as abandoned, not completed", async () => {
    const { diagnostics } = await open();

    const traceId = "t1";
    diagnostics.begin(traceId, "control.stop", "2026-01-02T09:00:00.000Z");
    diagnostics.record({
      entryId: "e1",
      at: "2026-01-02T09:00:00.500Z",
      source: "host",
      level: "info",
      code: "stop_requested",
      message: "A stop was requested.",
      context: {},
      traceId,
    });

    // No `end` call: the process that would have made it is the operation this
    // check is about.
    const [trace] = diagnostics.traces();
    expect(trace?.outcome).toBe("abandoned");
    expect(trace?.endedAt).toBeUndefined();
    expect(trace?.entryIds).toEqual(["e1"]);
  });

  it("reports the outcome it was given once the operation ends", async () => {
    const { diagnostics } = await open();

    diagnostics.begin("t1", "control.stop", "2026-01-02T09:00:00.000Z");
    diagnostics.end("t1", "failed", "2026-01-02T09:00:01.000Z");

    const [trace] = diagnostics.traces();
    expect(trace).toMatchObject({
      traceId: "t1",
      operation: "control.stop",
      outcome: "failed",
      endedAt: "2026-01-02T09:00:01.000Z",
    });
  });

  it("correlates the entries one operation produced and leaves the rest out", async () => {
    const { diagnostics } = await open();

    diagnostics.begin("t1", "control.stop", "2026-01-02T09:00:00.000Z");
    diagnostics.record({
      entryId: "e1", at: "2026-01-02T09:00:00.100Z", source: "app", level: "info",
      code: "stop_submitted", message: "A stop was submitted.", context: {}, traceId: "t1",
    });
    diagnostics.record({
      entryId: "e2", at: "2026-01-02T09:00:00.200Z", source: "host", level: "error",
      code: "stop_settle_failed", message: "The stop did not settle.", context: {}, traceId: "t1",
    });
    diagnostics.record({
      entryId: "e3", at: "2026-01-02T09:00:00.300Z", source: "host", level: "info",
      code: "unrelated", message: "Something else.", context: {},
    });
    diagnostics.end("t1", "completed", "2026-01-02T09:00:01.000Z");

    // The two sources are read together rather than as unrelated lines, and the
    // uncorrelated entry is not swept in by "everything from that second".
    const [trace] = diagnostics.traces();
    expect(trace?.entryIds).toEqual(["e1", "e2"]);
    expect(diagnostics.entries({ traceId: "t1" }).map((entry) => entry.entryId)).toEqual(["e1", "e2"]);
  });

  it("survives a reopen, so a trace whose process died is still readable as abandoned", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ohara-diagnostics-"));
    roots.push(dir);
    const firstStore = await ExecutionStore.open(dir);
    const first = new DiagnosticStore(firstStore);
    first.begin("t1", "control.stop", "2026-01-02T09:00:00.000Z");
    first.record({
      entryId: "e1", at: "2026-01-02T09:00:00.100Z", source: "host", level: "info",
      code: "stop_requested", message: "A stop was requested.", context: {}, traceId: "t1",
    });
    // Released before the second open, because the lease is what stops two writers
    // sharing a data root — the reopen stands in for a later process, not a second
    // live one.
    await firstStore.close();

    // The point of `abandoned` is that it is decided by the *next* reader, because
    // the writer never got the chance to say anything.
    const second = new DiagnosticStore(await ExecutionStore.open(dir));
    const [trace] = second.traces();
    expect(trace?.outcome).toBe("abandoned");
    expect(trace?.entryIds).toEqual(["e1"]);
  });

  it("drops its oldest rows rather than refusing a new one when it is full", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ohara-diagnostics-"));
    roots.push(dir);
    // `docs/storage.md`: "The store is bounded… A full store drops its oldest records
    // instead of refusing new ones, because a diagnostic facility that stops recording
    // under load fails exactly when it is needed."
    const store = await ExecutionStore.open(dir);
    const diagnostics = new DiagnosticStore(store, { maxEntries: 2 });

    for (const id of ["e1", "e2", "e3"]) {
      diagnostics.record({
        entryId: id, at: `2026-01-02T09:00:0${id.slice(1)}.000Z`, source: "host", level: "info",
        code: "x", message: "m", context: {},
      });
    }

    // The newest three were offered; the two newest survive, and the write of `e3` did
    // not fail.
    expect(diagnostics.entries().map((entry) => entry.entryId)).toEqual(["e2", "e3"]);
    await store.close();
  });

  it("carries identifiers and counts, never content", async () => {
    const { diagnostics } = await open();

    diagnostics.record({
      entryId: "e1", at: "2026-01-02T09:00:00.000Z", source: "host", level: "warn",
      code: "record_unreadable", message: "The record could not be read.",
      // `context` is `Record<string, string | number | boolean>`: a caller cannot
      // put a payload in it without changing the type, and the store does not
      // redact what a caller hands it.
      context: { recordId: "r1", documentCount: 3, partial: true },
    });

    expect(diagnostics.entries()[0]?.context).toEqual({ recordId: "r1", documentCount: 3, partial: true });
  });
});
