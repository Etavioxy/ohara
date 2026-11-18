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

describe("buildArchiveService under an execution policy", () => {
  it("archives a record whose id is not the resource its policy grants on", async () => {
    // A policy that governs one execution grants on that execution, and the records filed
    // under it carry their own ids. Asking by record id never matches, so every such
    // record used to be refused — the archive was written, the manifest said `archived`,
    // and the command still failed. The caller now supplies the resource.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const objects = new ContentObjectStore(join(dir, "objects"));
    const records = new RecordService(store, objects);
    const policies = new PolicyStore(store);
    const executionId = "execution-7";
    const policyRef = `ohara://policy/execution/${executionId}`;
    policies.publish({
      id: policyRef,
      grants: [{ principalId: "host-user", resourceId: executionId, actions: ["read", "write"] }],
      inheritedRefs: [],
    });

    const published = await records.publish(
      {
        id: "checkpoint-abc",
        revision: "1",
        kind: "checkpoint",
        content: "checkpoint body",
        policyRef,
        recordedAt: "2026-01-01T00:00:00.000Z",
      },
      () => true,
    );
    const reference = "ohara://checkpoint/checkpoint-abc?revision=1";

    const archive = buildArchiveService({
      root: dir,
      store,
      objects,
      records,
      policies,
      resourceOfPolicy: (policy) => policy.startsWith("ohara://policy/execution/")
        ? policy.slice("ohara://policy/execution/".length)
        : undefined,
    });
    await archive.archive({
      reference,
      sha256: published.sha256,
      active: false,
      originalLocator: published.sha256,
    });

    // The move completed: the reference resolves from the archive, and the row says so.
    expect(await archive.resolve(reference)).toEqual(Buffer.from("checkpoint body"));
    expect(store.readArchive(reference)).toBeDefined();
    await store.close();
  });
});
