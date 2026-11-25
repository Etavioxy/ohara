import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-host-"));
  roots.push(dir);
  return dir;
}

/**
 * Starts a host and registers it for teardown before it can fail.
 *
 * The only way a host is started in this file: a case that constructs one directly closes it at the end of its
 * body, so any failed expectation above that line leaves a listening socket behind, and `afterEach` deletes the
 * runtime directory underneath it. Registering first means the close happens on every exit path, which is
 * `docs/testing/AGENTS.md` §Fixtures own their resources.
 */
async function startTracked(
  options: ConstructorParameters<typeof HostServer>[0],
): Promise<{ server: HostServer; published: Awaited<ReturnType<HostServer["listen"]>> }> {
  const server = new HostServer(options);
  servers.push(server);
  const published = await server.listen();
  return { server, published };
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function startServer(): Promise<{
  server: HostServer;
  origin: string;
  control: ControlService;
  credential: string;
}> {
  const control = new ControlService({ readInput: () => "input" });
  const { server, published } = await startTracked({ port: 0, control });
  return { server, origin: published.origin, control, credential: server.credential };
}

describe("HostServer", () => {
  it("accepts a control request and returns 202 with a request ID", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({
        requestId: "request-1",
        action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
      }),
    });

    expect(response.status).toBe(202);
    const body = (await response.json()) as { requestId: string };
    expect(body.requestId).toBe("request-1");
    await server.close();
  });

  it("rejects a mutating request without a matching Origin", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ requestId: "r", action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
    });

    expect(response.status).toBe(403);
    await server.close();
  });

  it("returns 400 for malformed input", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ nope: true }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("malformed_input");
    await server.close();
  });

  it("returns 409 for a revision conflict", async () => {
    const { server, origin, credential } = await startServer();
    const started = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ requestId: "r1", action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
    });
    const { executionId } = (await started.json()) as { executionId: string };

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({
        requestId: "r2",
        expectedRevision: 99,
        action: { kind: "stop", executionId },
      }),
    });

    expect(response.status).toBe(409);
    await server.close();
  });

  it("returns 404 for an unknown execution", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/executions/absent`, {
      headers: { origin, authorization: `Bearer ${credential}` },
    });

    expect(response.status).toBe(404);
    await server.close();
  });

  it("rejects a non-loopback Host header to resist DNS rebinding", async () => {
    const { server, origin, credential } = await startServer();
    const port = Number(new URL(origin).port);

    // `fetch` refuses to set Host, so the header is sent over a raw socket.
    const status = await new Promise<number>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(
          `GET /api/executions/absent HTTP/1.1\r\nHost: evil.example\r\nOrigin: ${origin}\r\nConnection: close\r\n\r\n`,
        );
      });
      socket.once("data", (chunk) => {
        const line = chunk.toString("utf8").split("\r\n")[0] ?? "";
        resolve(Number(line.split(" ")[1]));
        socket.destroy();
      });
      socket.once("error", reject);
    });

    expect(status).toBe(403);
    await server.close();
  });

  it("serves the built SPA assets when a directory is configured", async () => {
    const dir = await root();
    await writeFile(join(dir, "index.html"), "<!doctype html><title>O'Hara</title>");
    const control = new ControlService({ readInput: () => "input" });
    const { server, published } = await startTracked({ port: 0, control, assetsDirectory: dir });

    const response = await fetch(`${published.origin}/`);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("O'Hara");
    await server.close();
  });

  it("writes its endpoint record so a CLI client does not assume the port", async () => {
    const dir = await root();
    const control = new ControlService({ readInput: () => "input" });
    const { server, published } = await startTracked({ port: 0, control, runtimeDirectory: dir });

    const record = JSON.parse(await readFile(join(dir, "endpoint.json"), "utf8")) as { origin: string };

    expect(record.origin).toBe(published.origin);
    await server.close();
  });
});

describe("HostServer action validation", () => {
  it("rejects an unknown action kind as malformed input rather than an unknown execution", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ requestId: "r1", action: { kind: "bogus" } }),
    });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("malformed_input");
    await server.close();
  });

  it("rejects an action missing a required field", async () => {
    const { server, origin, credential } = await startServer();

    const response = await fetch(`${origin}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ requestId: "r1", action: { kind: "start", aboutMeRef: "a" } }),
    });

    expect(response.status).toBe(400);
    await server.close();
  });

  it("returns 404 when the action names an unreadable input", async () => {
    const control = new ControlService({ readInput: () => undefined });
    const { server, published } = await startTracked({ port: 0, control });

    const response = await fetch(`${published.origin}/api/requests`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: published.origin,
        authorization: `Bearer ${server.credential}`,
      },
      body: JSON.stringify({
        requestId: "r1",
        action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
      }),
    });

    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("unreadable_input");
    await server.close();
  });
});

describe("HostServer authentication", () => {
  it("rejects an API call without a bearer token", async () => {
    const { server, origin } = await startServer();

    const response = await fetch(`${origin}/api/executions/absent`, { headers: { origin } });

    expect(response.status).toBe(401);
    await server.close();
  });

  it("rejects an API call with the wrong bearer token", async () => {
    const { server, origin } = await startServer();

    const response = await fetch(`${origin}/api/executions/absent`, {
      headers: { origin, authorization: "Bearer wrong" },
    });

    expect(response.status).toBe(401);
    await server.close();
  });

  it("publishes the local credential beside the endpoint record", async () => {
    const dir = await root();
    const control = new ControlService({ readInput: () => "input" });
    const { server } = await startTracked({ port: 0, control, runtimeDirectory: dir });

    expect((await readFile(join(dir, "credential"), "utf8")).trim()).toBe(server.credential);
    await server.close();
  });

  it("does not accept the credential a previous host on this data root published", async () => {
    // `docs/storage.md` §Runtime directory: the credential "is regenerated with the host process: a value read
    // from an older copy is no longer valid". This is what `docs/desktop-app.md` §Credentials on ordinary
    // requests relies on to bound the interval between the broker answering and the request reaching the wire,
    // so it is asserted where it can be observed: a bearer read from the file a stopped host left behind, sent
    // to the host that replaced it on the same runtime directory.
    const dir = await root();
    const { server: first } = await startTracked({
      port: 0,
      control: new ControlService({ readInput: () => "input" }),
      runtimeDirectory: dir,
    });
    const staleCredential = (await readFile(join(dir, "credential"), "utf8")).trim();
    await first.close();

    // Adopted onto the port the first host released would be the ordinary case, not an edge one: the runtime
    // directory and the credential are what make this a restart, and the origin need not differ for that.
    await startTracked({
      port: 0,
      control: new ControlService({ readInput: () => "input" }),
      runtimeDirectory: dir,
    });
    // The origin comes from the record rather than from the object that started the host: the record is what a
    // discoverer reads, and pinning the test to it means the test fails if the two ever disagree.
    const serving = JSON.parse(await readFile(join(dir, "endpoint.json"), "utf8")) as { origin: string };
    const current = (await readFile(join(dir, "credential"), "utf8")).trim();

    // The file was replaced, and the new host answers only to its own value.
    expect(current).not.toBe(staleCredential);
    const stale = await fetch(`${serving.origin}/api/host`, {
      headers: { origin: serving.origin, authorization: `Bearer ${staleCredential}` },
    });
    expect(stale.status).toBe(401);
    const fresh = await fetch(`${serving.origin}/api/host`, {
      headers: { origin: serving.origin, authorization: `Bearer ${current}` },
    });
    expect(fresh.status).toBe(200);
  });
});
