import { openDriver } from "../../../src/storage/sqlite-driver.js";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

/**
 * spec.md: "Assign local execution state and cross-record relationships to
 * SQLite so headless execution and queries share durable metadata." A schema
 * that only creates missing tables cannot add a column to a table an older
 * build already made, and the new operations would then fail on every
 * persistent installation instead of only on fresh ones.
 */

const directories: string[] = [];

afterAll(async () => {
  // The directories are left for inspection on failure and removed on success.
  for (const dir of directories.splice(0)) {
    await import("node:fs/promises").then((fs) => fs.rm(dir, { recursive: true, force: true }));
  }
});

function root(): string {
  const dir = join(tmpdir(), `ohara-migrate-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  directories.push(dir);
  return dir;
}

describe("schema migration", () => {
  it("adds the columns a database from an older build lacks", async () => {
    const dir = root();
    // The inbox table as an older build made it: no `derived_from_json`.
    const old = openDriver(join(dir, "state.sqlite"));
    old.exec(`
      create table inbox (
        id text primary key,
        recipient_id text not null,
        sender_id text,
        kind text not null,
        payload_ref text not null,
        source_refs_json text not null default '[]',
        state text not null,
        native_input_entry_id text
      );
    `);
    old.close();

    const store = await ExecutionStore.open(dir);
    try {
      // The new operation writes the column the old table lacked.
      store.recordInboxEntry({
        id: "message-1",
        recipientId: "execution-2",
        kind: "message",
        payloadRef: "ohara://message/message-1?revision=1",
        sourceRefs: [],
        derivedFrom: ["ohara://material/wider?revision=1"],
        state: "accepted",
      });

      expect(store.readInbox("execution-2")).toEqual([
        expect.objectContaining({ id: "message-1", derivedFrom: ["ohara://material/wider?revision=1"] }),
      ]);
    } finally {
      await store.close();
    }
  });
});
