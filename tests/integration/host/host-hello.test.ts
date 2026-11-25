import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-hello-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function start(): Promise<{ origin: string; credential: string; close(): Promise<void> }> {
  const server = new HostServer({ port: 0, control: new ControlService({ readInput: () => "input" }) });
  servers.push(server);
  const published = await server.listen();
  return {
    origin: published.origin,
    credential: server.credential,
    async close() {
      await server.close();
    },
  };
}

/**
 * `docs/host-connection-protocol.md` §Negotiation: "After exchange, `GET /api/host`
 * returns" a `HostHello` with `hostId`, `instanceId`, `protocol`, `capabilities` and
 * `configurationRevision`. "A different major blocks mutation and reports
 * `protocol_incompatible`."
 *
 * The route is what a client negotiates against before it sends anything else, so a
 * host that answers its control surface without one leaves the client guessing which
 * major it is talking to.
 */
describe("GET /api/host", () => {
  it("answers the hello the contract names", async () => {
    const host = await start();
    try {
      const response = await fetch(`${host.origin}/api/host`, {
        headers: { authorization: `Bearer ${host.credential}` },
      });
      expect(response.status).toBe(200);

      const hello = (await response.json()) as Record<string, unknown>;
      expect(typeof hello["hostId"]).toBe("string");
      expect(typeof hello["instanceId"]).toBe("string");
      expect(hello["protocol"]).toEqual({ major: 1, minor: 0 });
      // The capabilities this host actually offers. Advertising one whose route does
      // not exist is how a client ends up with a feature that answers 404 — and
      // `resource_edit` names `POST /api/resources/:id/revisions`, which this host does
      // not serve, so its absence is the assertion that matters here.
      expect(hello["capabilities"]).toEqual(expect.arrayContaining(["run_control", "observe"]));
      expect(hello["capabilities"]).not.toContain("resource_edit");
      expect(typeof hello["configurationRevision"]).toBe("string");
    } finally {
      await host.close();
    }
  });

  it("refuses an unauthenticated hello", async () => {
    const host = await start();
    try {
      const response = await fetch(`${host.origin}/api/host`);
      expect(response.status).toBe(401);
    } finally {
      await host.close();
    }
  });

  it("keeps the instance identity stable across requests and distinct from the host identity", async () => {
    const host = await start();
    try {
      const read = async (): Promise<Record<string, unknown>> =>
        (await (await fetch(`${host.origin}/api/host`, {
          headers: { authorization: `Bearer ${host.credential}` },
        })).json()) as Record<string, unknown>;

      const first = await read();
      const second = await read();
      // `instanceId` names this running process and `hostId` names the durable host:
      // a restart changes one and not the other, which is why they are two fields.
      expect(second["instanceId"]).toBe(first["instanceId"]);
      expect(second["hostId"]).toBe(first["hostId"]);
      expect(second["instanceId"]).not.toBe(second["hostId"]);
    } finally {
      await host.close();
    }
  });
});
