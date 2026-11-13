import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { buildArchiveService } from "../../../src/storage/archive-services.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-archive-services-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("buildArchiveService", () => {
  it("resolves the policy from the record rather than from the caller", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const objects = new ContentObjectStore(join(dir, "objects"));
    const records = new RecordService(store, objects);
    const policies = new PolicyStore(store);
    // The policy the record names has to exist: an archive operation authorizes
    // against it, and a policy that was never published authorizes nothing.
    policies.publish({
      id: "ohara://policy/report?revision=1",
      grants: [{ principalId: "host-user", resourceId: "report-1", actions: ["read"] }],
      inheritedRefs: [],
    });

    const published = await records.publish(
      {
        id: "report-1",
        revision: "1",
        kind: "report",
        content: "the report body",
        policyRef: "ohara://policy/report?revision=1",
        recordedAt: "2026-01-01T00:00:00.000Z",
      },
      () => true,
    );

    const archive = buildArchiveService({ root: dir, store, objects, records, policies });
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: published.sha256,
      active: false,
      originalLocator: published.sha256,
    });

    // The policy comes from the record, so a caller cannot archive restricted
    // content under a looser policy.
    expect(archive.policyOf("ohara://report/report-1?revision=1")).toBe("ohara://policy/report?revision=1");
    await store.close();
  });

  it("archives a record and resolves it back through the archive", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const objects = new ContentObjectStore(join(dir, "objects"));
    const records = new RecordService(store, objects);
    const policies = new PolicyStore(store);
    const reference = "ohara://report/report-1?revision=1";
    policies.publish({
      id: "ohara://policy/report?revision=1",
      grants: [{ principalId: "host-user", resourceId: "report-1", actions: ["read"] }],
      inheritedRefs: [],
    });

    const published = await records.publish(
      {
        id: "report-1",
        revision: "1",
        kind: "report",
        content: "the report body",
        policyRef: "ohara://policy/report?revision=1",
        recordedAt: "2026-01-01T00:00:00.000Z",
      },
      () => true,
    );

    const archive = buildArchiveService({ root: dir, store, objects, records, policies });
    await archive.archive({
      reference,
      sha256: published.sha256,
      active: false,
      originalLocator: published.sha256,
    });

    // The record is still resolvable after the move, and the archive row records
    // where it went.
    expect(await archive.resolve(reference)).toEqual(Buffer.from("the report body"));
    expect(store.readArchive(reference)).toBeDefined();
    await store.close();
  });
});
