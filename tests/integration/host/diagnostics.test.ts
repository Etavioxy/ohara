import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { DiagnosticStore } from "../../../src/storage/diagnostics.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-host-diagnostics-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function startServer(): Promise<{
  origin: string;
  credential: string;
  diagnostics: DiagnosticStore;
  close(): Promise<void>;
}> {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  const diagnostics = new DiagnosticStore(store);
  const control = new ControlService({ readInput: () => "input" });
  const server = new HostServer({
    port: 0,
    control,
    store,
    diagnostics,
    // A read that fails is the ordinary host-side failure this check uses: it is a
    // real request the host served, not a synthetic call into the store.
    readRecord: async () => {
      throw new Error("the record object is missing from the content store");
    },
  });
  servers.push(server);
  const published = await server.listen();
  return {
    origin: published.origin,
    credential: server.credential,
    diagnostics,
    async close() {
      await server.close();
      await store.close();
    },
  };
}

/**
 * `docs/storage.md` §Diagnostic records: entries carry `at`, `source`, `level`, a
 * stable `code`, a human `message` and a `context` of identifiers and counts; "A
 * trace that never ends is `abandoned` rather than `completed`"; reading requires
 * host-user authorization.
 *
 * The host is the writer here, because the contract says `source: "host"` covers
 * "O'Hara's own runtime: errors, failed reads, rejected writes and unexpected
 * states" — a store nothing writes to is the defect this check exists to catch.
 */
describe("the host's diagnostic records", () => {
  it("records a failed read as a host entry with a trace that ended failed", async () => {
    const host = await startServer();
    try {
      const response = await fetch(`${host.origin}/api/records/missing?revision=1`, {
        headers: { authorization: `Bearer ${host.credential}` },
      });
      expect(response.status).toBe(503);

      const [entry] = host.diagnostics.entries();
      expect(entry).toMatchObject({
        source: "host",
        level: "error",
        code: "record_read_failed",
        // The context holds identifiers, never the record body or the message the
        // failure carried: `docs/storage.md` makes a content-bearing field a defect
        // in the call site.
        context: { recordId: "missing", revision: "1" },
      });
      expect(entry?.message.length).toBeGreaterThan(0);
      expect(entry?.traceId).toBeDefined();

      const [trace] = host.diagnostics.traces();
      expect(trace).toMatchObject({ outcome: "failed", operation: "record.read" });
      expect(trace?.entryIds).toEqual([entry?.entryId]);
    } finally {
      await host.close();
    }
  });

  it("records an accepted operation as a trace that ended completed", async () => {
    const host = await startServer();
    try {
      const response = await fetch(`${host.origin}/api/requests`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: host.origin, authorization: `Bearer ${host.credential}` },
        body: JSON.stringify({
          requestId: "request-1",
          action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
        }),
      });
      expect(response.status).toBe(202);

      const [trace] = host.diagnostics.traces();
      expect(trace).toMatchObject({ operation: "control.start", outcome: "completed" });
      expect(trace?.endedAt).toBeDefined();
    } finally {
      await host.close();
    }
  });

  it("leaves a trace that the process never closed readable as abandoned", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    const diagnostics = new DiagnosticStore(store);
    // Written by a store whose process then died: nothing will ever call `end`.
    diagnostics.begin("died-mid-operation", "control.stop", "2026-01-02T09:00:00.000Z");

    const reopened = new DiagnosticStore(store);
    const [trace] = reopened.traces();
    expect(trace?.outcome).toBe("abandoned");
    expect(trace?.endedAt).toBeUndefined();
    await store.close();
  });
});
