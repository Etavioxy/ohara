import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { HostServer } from "../../../src/host/server.js";
import { ObservationEndpoint } from "../../../src/host/observation.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { CursorCodec } from "../../../src/storage/cursor.js";
import { RunObservationReader } from "../../../src/host/run-observation-reader.js";

/**
 * The observation upgrade's origin decision, on an enrolled client origin.
 *
 * `docs/host-connection-protocol.md` §Discovery and trust: "An observation connection runs the
 * same decision at upgrade: the Origin of the upgrade request must fall in the same allowed set
 * before the authentication frame exchange begins. A refused upgrade establishes no connection
 * and returns no authentication error — it did not pass the origin check, which is not an
 * authentication failure."
 */

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-origin-ws-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function host(trustedClientOrigins: string[]): Promise<{
  origin: string;
  close(): Promise<void>;
}> {
  const dataRoot = await root();
  const store = await ExecutionStore.open(dataRoot);
  const server = new HostServer({
    port: 0,
    control: new ControlService({ readInput: () => "input" }),
    store,
    trustedClientOrigins,
  });
  servers.push(server);
  const published = await server.listen();
  const reader = new RunObservationReader({
    store,
    authorizeExecution: () => true,
    authorizeRecord: () => true,
    activeEntryIdsOf: () => undefined,
  });
  const cursors = await CursorCodec.open(join(dataRoot, "runtime"));
  const endpoint = new ObservationEndpoint({
    server: server.server!,
    store,
    cursors,
    origin: published.origin,
    originTrust: server.originTrust,
    limits: { heartbeatMs: 15_000, maxFrameBytes: 1_048_576, maxBacklogBytes: 8_388_608 },
    authenticate: (token) => (token === "good-token" ? "user-1" : undefined),
    authorize: () => true,
    authorizationRevisionOf: () => "1",
    readSnapshot: (principalId, runId) => reader.snapshot(principalId, runId),
    readEvents: (principalId, runId, after, through) => reader.events(principalId, runId, after, through),
    rootRunOf: () => "execution-1",
  });
  return {
    origin: published.origin,
    async close() {
      await endpoint.close();
      await server.close();
      await store.close();
    },
  };
}

function upgrade(origin: string, requestOrigin: string): Promise<{ opened: boolean; status?: number }> {
  const url = new URL("/api/observe", origin);
  url.protocol = "ws:";
  return new Promise((resolve) => {
    // The client's own Origin header, not a query parameter: the upgrade decision reads the
    // header a browser sets, which is the value the enrolment is compared against.
    const ws = new WebSocket(url, { origin: requestOrigin });
    ws.on("unexpected-response", (_request, response: { statusCode?: number }) => {
      // A refused upgrade fails the handshake before any frame; the status is what says the
      // origin was refused rather than a credential being wrong.
      resolve({ opened: false, status: response.statusCode });
    });
    ws.once("open", () => {
      ws.close();
      resolve({ opened: true });
    });
    ws.once("error", () => resolve({ opened: false }));
  });
}

describe("an enrolled client origin's observation upgrade", () => {
  it("is accepted, because the same origin reached the HTTP surface", async () => {
    const h = await host(["app://ohara"]);
    try {
      const result = await upgrade(h.origin, "app://ohara");
      expect(result.opened, "an enrolled origin could not open its own live connection").toBe(true);
    } finally {
      await h.close();
    }
  }, 30_000);

  it("is refused for an origin that was never enrolled, before any authentication frame", async () => {
    const h = await host(["app://ohara"]);
    try {
      const result = await upgrade(h.origin, "http://evil.example");
      expect(result.opened).toBe(false);
      // "returns no authentication error": the refusal is the origin, and a client that read a
      // 401 here would go looking for a credential it already had.
      expect(result.status).toBe(403);
    } finally {
      await h.close();
    }
  }, 30_000);

  it("still accepts the host's own origin", async () => {
    const h = await host(["app://ohara"]);
    try {
      const result = await upgrade(h.origin, h.origin);
      expect(result.opened).toBe(true);
    } finally {
      await h.close();
    }
  }, 30_000);
});
