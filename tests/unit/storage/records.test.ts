import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-records-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function service(): Promise<{ records: RecordService; store: ExecutionStore }> {
  const dir = await root();
  const store = await ExecutionStore.open(dir);
  const objects = new ContentObjectStore(join(dir, "objects"));
  return { records: new RecordService(store, objects), store };
}

const allowAll = () => true;
const denyAll = () => false;

describe("RecordService", () => {
  it("writes content as an object and records its identity", async () => {
    const { records, store } = await service();

    const written = await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "a report body",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);

    expect(written.sha256).toHaveLength(64);
    expect(store.readRecord("probe-1", "1", allowAll)).toMatchObject({
      id: "probe-1",
      revision: "1",
      kind: "report",
      sha256: written.sha256,
      policyRef: "probe-policy",
    });

    await store.close();
  });

  it("reads the content back by identity", async () => {
    const { records, store } = await service();
    await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "a report body",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);

    const content = await records.read("probe-1", "1", allowAll);

    expect(content?.toString("utf8")).toBe("a report body");

    await store.close();
  });

  it("returns nothing to a caller the policy does not authorize", async () => {
    const { records, store } = await service();
    await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "a report body",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);

    expect(await records.read("probe-1", "1", denyAll)).toBeUndefined();

    await store.close();
  });

  it("makes an unauthorized read indistinguishable from a missing record", async () => {
    const { records, store } = await service();
    await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "a report body",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);

    const denied = await records.read("probe-1", "1", denyAll);
    const missing = await records.read("probe-9", "1", allowAll);

    expect(denied).toBeUndefined();
    expect(missing).toBeUndefined();

    await store.close();
  });

  it("keeps each published revision addressable", async () => {
    const { records, store } = await service();
    await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "first",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);
    await records.publish({
      id: "probe-1",
      revision: "2",
      kind: "report",
      content: "second",
      policyRef: "probe-policy",
      recordedAt: "2026-01-02T00:00:00.000Z",
    }, allowAll);

    expect((await records.read("probe-1", "1", allowAll))?.toString("utf8")).toBe("first");
    expect((await records.read("probe-1", "2", allowAll))?.toString("utf8")).toBe("second");

    await store.close();
  });

  it("refuses a publish from a producer that may not write under the policy", async () => {
    const { records, store } = await service();

    await expect(
      records.publish(
        {
          id: "probe-1",
          revision: "1",
          kind: "report",
          content: "a report body",
          policyRef: "probe-policy",
          recordedAt: "2026-01-01T00:00:00.000Z",
        },
        denyAll,
      ),
    ).rejects.toThrow(/may not publish/);

    // Nothing was written: a refused publish must not leave a row behind.
    expect(store.readRecord("probe-1", "1", allowAll)).toBeUndefined();

    await store.close();
  });

  it("does not publish a second row for a revision that already exists", async () => {
    const { records, store } = await service();
    const first = await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "first",
      policyRef: "probe-policy",
      recordedAt: "2026-01-01T00:00:00.000Z",
    }, allowAll);
    const second = await records.publish({
      id: "probe-1",
      revision: "1",
      kind: "report",
      content: "different",
      policyRef: "probe-policy",
      recordedAt: "2026-01-02T00:00:00.000Z",
    }, allowAll);

    expect(second.sha256).toBe(first.sha256);
    expect((await records.read("probe-1", "1", allowAll))?.toString("utf8")).toBe("first");

    await store.close();
  });
});
