import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";

/**
 * An enrolled client origin at the HTTP surface.
 *
 * `docs/host-connection-protocol.md` §Discovery and trust: an enrolment "is a whole origin,
 * scheme and port included, and the comparison does no prefix matching"; anything not
 * enrolled answers `403` with the code `forbidden_origin`; a preflight "is answered only for
 * these origins, and an unenrolled origin gets the result it would get without CORS support."
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-origin-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function startServer(options: { trustedClientOrigins?: string[] } = {}): Promise<{
  server: HostServer;
  origin: string;
  credential: string;
}> {
  const server = new HostServer({
    port: 0,
    control: new ControlService({ readInput: () => "input" }),
    ...(options.trustedClientOrigins === undefined
      ? {}
      : { trustedClientOrigins: options.trustedClientOrigins }),
  });
  const published = await server.listen();
  return { server, origin: published.origin, credential: server.credential };
}

describe("an enrolled client origin", () => {
  it("reaches the handler on an ordinary request and is named in the reply", async () => {
    const { server, origin, credential } = await startServer({ trustedClientOrigins: ["app://ohara"] });
    try {
      const response = await fetch(`${origin}/api/requests`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "app://ohara", authorization: `Bearer ${credential}` },
        body: JSON.stringify({ requestId: "enrolled", action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
      });

      expect(response.status).toBe(202);
      // The client is told which origin was allowed, because it cannot read the request's own
      // headers back and a browser refuses to hand the body over without it.
      expect(response.headers.get("access-control-allow-origin")).toBe("app://ohara");
    } finally {
      await server.close();
    }
  });

  it("is refused when the request's origin matches only the beginning of the enrolment", async () => {
    const { server, origin, credential } = await startServer({ trustedClientOrigins: ["app://ohara"] });
    try {
      const response = await fetch(`${origin}/api/requests`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "app://ohara.evil",
          authorization: `Bearer ${credential}`,
        },
        body: JSON.stringify({ requestId: "prefixed", action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
      });

      expect(response.status).toBe(403);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe("forbidden_origin");
      // "the response carries no enrolled origin value" — the refusal does not become an
      // oracle for what is enrolled.
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("answers a preflight with the methods and headers it accepts", async () => {
    const { server, origin } = await startServer({ trustedClientOrigins: ["app://ohara"] });
    try {
      const response = await fetch(`${origin}/api/requests`, {
        method: "OPTIONS",
        headers: {
          origin: "app://ohara",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization, content-type",
        },
      });

      expect(response.status).toBeLessThan(300);
      expect(response.headers.get("access-control-allow-origin")).toBe("app://ohara");
      expect(response.headers.get("access-control-allow-methods")).toContain("POST");
      expect(response.headers.get("access-control-allow-headers")).toContain("authorization");
      // A preflight is a question, not a request: nothing it carries is authorized or effectful.
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("gives an unenrolled origin the result it would get without CORS support", async () => {
    const { server, origin } = await startServer({ trustedClientOrigins: ["app://ohara"] });
    try {
      const response = await fetch(`${origin}/api/requests`, {
        method: "OPTIONS",
        headers: { origin: "http://evil.example", "access-control-request-method": "POST" },
      });

      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(response.headers.get("access-control-allow-methods")).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("still admits the host's own origin with nothing enrolled", async () => {
    const { server, origin, credential } = await startServer();
    try {
      const response = await fetch(`${origin}/api/requests`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, authorization: `Bearer ${credential}` },
        body: JSON.stringify({ requestId: "own", action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
      });

      expect(response.status).toBe(202);
    } finally {
      await server.close();
    }
  });
});
