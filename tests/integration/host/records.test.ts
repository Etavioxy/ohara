import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { parseReference } from "../../../src/storage/reference.js";
import { QueryCache } from "../../../app/link/query-cache.js";
import { afterEach, describe, expect, it } from "vitest";

/** Roots created by a fixture; a failed setup must not leak one. */
const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function harness() {
  const root = await mkdtemp(join(tmpdir(), "ohara-record-http-"));
    roots.push(root);
  const store = await ExecutionStore.open(root);
  const records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
  const server = new HostServer({
    port: 0, store, control: new ControlService({ readInput: () => undefined }),
    async readRecord(principal, id, revision) {
      const authorize = (policy: string) => principal === "host-user" && policy === "public-policy";
      const record = records.describe(id, revision, authorize);
      if (record === undefined) return undefined;
      const body = await records.read(id, revision, authorize);
      if (body === undefined) return undefined;
      return { id, revision, kind: record.kind, encoding: "utf8", body: body.toString("utf8") };
    },
  });
  servers.push(server);
  const endpoint = await server.listen();
  return {
    origin: endpoint.origin, server, records,
    async close() {
      await server.close();
      await store.close();
      if (!root.startsWith(join(tmpdir(), "ohara-record-http-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe("authorized concrete record HTTP reads", () => {
  it("makes denied and missing records indistinguishable before returning metadata or content", async () => {
    const h = await harness();
    try {
      await h.records.publish({
        id: "private-report", revision: "1", kind: "report", content: "Protected fixture content.",
        policyRef: "private-policy", recordedAt: "2026-01-02T09:00:00.000Z",
      }, () => true);
      const unavailable = [];
      for (const id of ["private-report", "absent-report"]) {
        const response = await fetch(`${h.origin}/api/records/${id}?revision=1`, {
          headers: { authorization: `Bearer ${h.server.credential}` },
        });
        unavailable.push({ status: response.status, body: await response.json() });
      }
      expect(unavailable).toEqual([
        { status: 404, body: { code: "resource_unavailable", message: "The record is unavailable." } },
        { status: 404, body: { code: "resource_unavailable", message: "The record is unavailable." } },
      ]);
    } finally {
      await h.close();
    }
  });

  it("requires authentication and a concrete revision instead of resolving a latest alias", async () => {
    const h = await harness();
    try {
      const unauthorized = await fetch(`${h.origin}/api/records/report-1?revision=1`);
      expect(unauthorized.status).toBe(401);
      for (const suffix of ["", "?revision=latest", "?revision="]) {
        const response = await fetch(`${h.origin}/api/records/report-1${suffix}`, {
          headers: { authorization: `Bearer ${h.server.credential}` },
        });
        expect(response.status).toBe(400);
      }
    } finally {
      await h.close();
    }
  });

  it("reports an unavailable record capability instead of returning an empty successful body", async () => {
    const server = new HostServer({ port: 0, control: new ControlService({ readInput: () => undefined }) });
    servers.push(server);
    const endpoint = await server.listen();
    try {
      const response = await fetch(`${endpoint.origin}/api/records/report-1?revision=1`, {
        headers: { authorization: `Bearer ${server.credential}` },
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "record_reads_unavailable" });
    } finally {
      await server.close();
    }
  });

  it("feeds the ordinary QueryCache from an actual immutable published report", async () => {
    const h = await harness();
    try {
      await h.records.publish({
        id: "report-1", revision: "1", kind: "report", content: "# A fixture report\n\nThe evidence has a boundary.",
        policyRef: "public-policy", recordedAt: "2026-01-02T09:00:00.000Z",
      }, () => true);
      const cache = new QueryCache({
        async fetch(key) {
          const ref = parseReference(key.recordRef);
          const response = await globalThis.fetch(`${h.origin}/api/records/${encodeURIComponent(ref.id)}?revision=${encodeURIComponent(key.revision)}`, {
            headers: { authorization: `Bearer ${h.server.credential}` },
          });
          expect(response.status).toBe(200);
          const record = await response.json() as { id: string; revision: string; encoding: string; body: string };
          expect(record).toMatchObject({ id: "report-1", revision: "1", encoding: "utf8" });
          return record.body;
        },
      });

      expect(await cache.read({
        hostId: h.origin, recordRef: "ohara://report/report-1?revision=1", revision: "1", authorizationRevision: "1",
      }))
        .toBe("# A fixture report\n\nThe evidence has a boundary.");
      expect(cache.size()).toBe(1);
    } finally {
      await h.close();
    }
  });
});
