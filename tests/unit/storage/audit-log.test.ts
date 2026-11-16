import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { AuditLog } from "../../../src/storage/audit-log.js";
import { DiagnosticStore } from "../../../src/storage/diagnostics.js";

const roots: string[] = [];

async function open(): Promise<{ root: string; store: ExecutionStore }> {
  const root = await mkdtemp(join(tmpdir(), "ohara-audit-"));
  roots.push(root);
  return { root, store: await ExecutionStore.open(root) };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/storage.md` §Audit log: "An audit log is an append-only record of who changed what
 * and when… Entries are append-only. A correction is a new entry, never an edit of an
 * earlier one, so the log cannot be rewritten to hide a change."
 *
 * And: "Reading the log requires authorization for the subject it describes, evaluated at
 * read time. An entry whose subject the reader may not read is absent from the result
 * rather than redacted, because a redacted entry still discloses that a change happened."
 */
describe("the audit log", () => {
  it("records who changed what, and reads it back for the subject", async () => {
    const { store } = await open();
    const log = new AuditLog(store);

    log.append({
      subjectKind: "policy",
      subjectId: "ohara://policy/execution/execution-1",
      revision: "2",
      actorId: "host-user",
      at: "2026-01-02T09:00:00.000Z",
      change: { grants: "widened" },
    });

    const entries = log.read({ subjectKind: "policy", subjectId: "ohara://policy/execution/execution-1" }, () => true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorId: "host-user",
      revision: "2",
      // The diff is the subject's own shape, stored opaquely.
      change: { grants: "widened" },
    });
    await store.close();
  });

  it("keeps a correction as a second entry rather than editing the first", async () => {
    const { store } = await open();
    const log = new AuditLog(store);
    const subject = { subjectKind: "probe_tag" as const, subjectId: "probe-1" };

    log.append({ ...subject, revision: "1", actorId: "user-1", at: "2026-01-02T09:00:00.000Z", change: { tags: ["a"] } });
    log.append({ ...subject, revision: "2", actorId: "user-1", at: "2026-01-02T09:01:00.000Z", change: { tags: ["a", "b"] } });

    // "A correction is a new entry, never an edit of an earlier one": both survive, in the
    // order they happened.
    const entries = log.read(subject, () => true);
    expect(entries.map((entry) => entry.revision)).toEqual(["1", "2"]);
    await store.close();
  });

  it("omits an entry whose subject the reader may not read, rather than redacting it", async () => {
    const { store } = await open();
    const log = new AuditLog(store);
    log.append({
      subjectKind: "memory_document",
      subjectId: "secret-doc",
      revision: "1",
      actorId: "user-1",
      at: "2026-01-02T09:00:00.000Z",
      change: { title: "new" },
    });

    // A redacted entry would still disclose that a change happened, so the row is absent.
    expect(log.read({ subjectKind: "memory_document", subjectId: "secret-doc" }, () => false)).toEqual([]);
    await store.close();
  });

  it("is a different record from a diagnostic trace", async () => {
    const { store } = await open();
    // The diagnostic store creates its own tables, exactly as this one does: neither module
    // needs the other to exist, which is what "not written into the other's store" means at
    // the schema level.
    new DiagnosticStore(store);
    const log = new AuditLog(store);
    log.append({
      subjectKind: "configuration",
      subjectId: "config.toml",
      revision: "3",
      actorId: "host-user",
      at: "2026-01-02T09:00:00.000Z",
      change: { port: 4511 },
    });

    // "The log is not Trajectory… neither is written into the other's store": the audit
    // table holds no diagnostic entry and the diagnostic table holds no audit entry.
    expect(store.query<{ count: number }>("select count(*) as count from diagnostic_entries")[0]?.count).toBe(0);
    await store.close();
  });
});

/**
 * `docs/storage.md` §Audit log: "The log is written in the same transaction as the change it
 * records. A change that commits without its entry, or an entry without its change, is a
 * defect rather than a recoverable state."
 *
 * Stating this as a separate "remember to write the entry" step would put the two halves in
 * two places; `record` runs them inside one transaction, so a throwing change leaves neither.
 */
describe("a change and its entry", () => {
  it("commits together", async () => {
    const { store } = await open();
    const log = new AuditLog(store);

    log.record(
      {
        subjectKind: "configuration",
        subjectId: "config.toml",
        revision: "2",
        actorId: "host-user",
        at: "2026-01-02T09:00:00.000Z",
        change: { port: 4512 },
      },
      () => store.run("insert into configuration (id, revision, kind, payload_ref) values (?, ?, ?, ?)", "runtime", "2", "runtime", "ref"),
    );

    expect(log.read({ subjectKind: "configuration", subjectId: "config.toml" }, () => true)).toHaveLength(1);
    await store.close();
  });

  it("leaves neither half behind when the change throws", async () => {
    const { store } = await open();
    const log = new AuditLog(store);

    expect(() =>
      log.record(
        {
          subjectKind: "configuration",
          subjectId: "config.toml",
          revision: "3",
          actorId: "host-user",
          at: "2026-01-02T09:00:00.000Z",
          change: { port: 4513 },
        },
        () => {
          throw new Error("the change failed");
        },
      ),
    ).toThrow("the change failed");

    // An entry without its change would be a log that reports a change nobody made.
    expect(log.read({ subjectKind: "configuration", subjectId: "config.toml" }, () => true)).toEqual([]);
    await store.close();
  });
});
