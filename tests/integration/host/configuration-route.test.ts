import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ConfigurationFileService } from "../../../src/host/configuration-service.js";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-config-route-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function start(audit?: { revision: string; previousRevision: string }[]): Promise<{
  origin: string;
  credential: string;
  dataRoot: string;
  close(): Promise<void>;
}> {
  const dataRoot = await root();
  seedConfiguration(dataRoot);
  const server = new HostServer({
    port: 0,
    control: new ControlService({ readInput: () => "input" }),
    configuration: new ConfigurationFileService(dataRoot),
    ...(audit === undefined ? {} : { auditConfigurationSave: (input) => { audit.push(input); } }),
  });
  servers.push(server);
  const published = await server.listen();
  return {
    origin: published.origin,
    credential: server.credential,
    dataRoot,
    async close() {
      await server.close();
    },
  };
}

function request(host: { origin: string; credential: string }, init: RequestInit = {}): Promise<Response> {
  return fetch(`${host.origin}/api/configuration`, {
    ...init,
    headers: {
      authorization: `Bearer ${host.credential}`,
      origin: host.origin,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/**
 * `docs/host-connection-protocol.md` §HTTP surface lists `GET /api/configuration`
 * ("Host configuration revision") and `PUT /api/configuration`
 * ("Revision-checked configuration update"); `docs/views/app-configuration.md`
 * §Raw file editing gives the read shape as `ConfigurationFileView`, and §Save and
 * effect says "Read responses include an immutable configuration revision. Save
 * submits the expected revision and request ID."
 *
 * The revision is what makes a save safe: two panels editing one file without one is
 * a last-writer-wins race where the second save silently discards the first.
 */
describe("the configuration route", () => {
  it("returns the file, its path and a revision", async () => {
    const host = await start();
    try {
      const response = await request(host);
      expect(response.status).toBe(200);

      const view = (await response.json()) as Record<string, unknown>;
      expect(view["path"]).toBe(join(host.dataRoot, CONFIGURATION_FILENAME));
      expect(typeof view["text"]).toBe("string");
      // The document the host writes on first run, recognised by a section it always carries. It
      // declares no profile, so an assertion on one would demand a value the contract forbids.
      expect(view["text"]).toContain("[connection]");
      expect(typeof view["revision"]).toBe("string");
      expect(view["parseErrors"]).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("changes the revision when the content changes and not otherwise", async () => {
    const host = await start();
    try {
      const first = (await (await request(host)).json()) as Record<string, unknown>;
      const second = (await (await request(host)).json()) as Record<string, unknown>;
      // Reading twice is the same immutable revision: a revision that moved on every
      // read would make every save a conflict.
      expect(second["revision"]).toBe(first["revision"]);

      await writeFile(join(host.dataRoot, CONFIGURATION_FILENAME), "[connection]\nport = 4512\n", "utf8");

      const third = (await (await request(host)).json()) as Record<string, unknown>;
      expect(third["revision"]).not.toBe(first["revision"]);
    } finally {
      await host.close();
    }
  });

  it("saves when the expected revision is current, and reports the new one", async () => {
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({
          requestId: "request-1",
          expectedRevision: view["revision"],
          text: "[connection]\nport = 4599\n",
        }),
      });
      expect(response.status).toBe(200);

      const saved = (await response.json()) as Record<string, unknown>;
      expect(saved["revision"]).not.toBe(view["revision"]);
      expect(await readFile(join(host.dataRoot, CONFIGURATION_FILENAME), "utf8")).toBe("[connection]\nport = 4599\n");
    } finally {
      await host.close();
    }
  });

  it("records an audit entry for a save and none for a refusal", async () => {
    const audit: { revision: string; previousRevision: string }[] = [];
    const host = await start(audit);
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      await request(host, {
        method: "PUT",
        body: JSON.stringify({ requestId: "request-1", expectedRevision: view["revision"], text: "[connection]\nport = 4599\n" }),
      });
      // A stale save is refused, so nothing changed and nothing may be logged: an entry
      // for a change that did not happen is as wrong as a change without one.
      await request(host, {
        method: "PUT",
        body: JSON.stringify({ requestId: "request-2", expectedRevision: view["revision"], text: "[connection]\nport = 4600\n" }),
      });

      // `docs/storage.md` §Audit log: "A change that commits without its entry, or an entry
      // without its change, is a defect rather than a recoverable state."
      expect(audit).toHaveLength(1);
      expect(audit[0]?.previousRevision).toBe(view["revision"]);
      expect(audit[0]?.revision).not.toBe(view["revision"]);
    } finally {
      await host.close();
    }
  });

  it("refuses a stale revision with 409 and keeps the file", async () => {
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      const before = await readFile(join(host.dataRoot, CONFIGURATION_FILENAME), "utf8");

      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({ requestId: "request-1", expectedRevision: "not-the-current-one", text: "[connection]\nport = 4599\n" }),
      });

      // 409 rather than 400: the body was well formed and the caller was authorized;
      // what is wrong is that they edited a revision that has since moved.
      expect(response.status).toBe(409);
      expect(await readFile(join(host.dataRoot, CONFIGURATION_FILENAME), "utf8")).toBe(before);
    } finally {
      await host.close();
    }
  });

  it("refuses text that does not parse and does not write it", async () => {
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      const before = await readFile(join(host.dataRoot, CONFIGURATION_FILENAME), "utf8");

      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({
          requestId: "request-1",
          expectedRevision: view["revision"],
          // An unterminated string: the contract says a parse error is reported with
          // its position and the file is not saved until it parses.
          text: '[connection]\nport = "4511\n',
        }),
      });

      expect(response.status).toBe(422);
      const body = (await response.json()) as { parseErrors?: { line: number; column: number }[] };
      expect(body.parseErrors?.[0]?.line).toBe(2);
      expect(await readFile(join(host.dataRoot, CONFIGURATION_FILENAME), "utf8")).toBe(before);
    } finally {
      await host.close();
    }
  });

  it("reports a duplicate key as a parse error at its position", async () => {
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({
          requestId: "request-1",
          expectedRevision: view["revision"],
          text: "[connection]\nport = 4511\nport = 4512\n",
        }),
      });

      expect(response.status).toBe(422);
      const body = (await response.json()) as { parseErrors?: { line: number; message: string }[] };
      // The second occurrence is the one that is wrong: the first defined the key.
      expect(body.parseErrors?.[0]?.line).toBe(3);
    } finally {
      await host.close();
    }
  });

  it("reports a document it cannot read instead of answering with an empty one", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "a file that fails to parse is reported
    // rather than replaced with defaults". A file that cannot be read at all is the same failure with
    // one more cause, and answering 200 with empty text would hand the panel a blank document it can
    // save over the file the host could not read.
    const host = await start();
    try {
      await rm(join(host.dataRoot, CONFIGURATION_FILENAME));
      await mkdir(join(host.dataRoot, CONFIGURATION_FILENAME));

      const response = await request(host);

      expect(response.status).toBe(503);
      const body = (await response.json()) as { code?: string; message?: string };
      expect(body.code).toBe("configuration_unreadable");
      expect(body.message).toContain(CONFIGURATION_FILENAME);
    } finally {
      await host.close();
    }
  });

  it("refuses to write over a document it cannot read", async () => {
    // `docs/views/app-configuration.md` §Configuration file: an existing file "is never overwritten", and
    // an unreadable one is not replaced with defaults. The saved revision is the hash of empty text, so a
    // save that matched it would replace a file nobody had read — and the GET already refuses the same
    // document, which would make the two methods disagree about one resource.
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as { revision: string };
      await rm(join(host.dataRoot, CONFIGURATION_FILENAME));
      await mkdir(join(host.dataRoot, CONFIGURATION_FILENAME));

      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({
          requestId: "request-unreadable",
          expectedRevision: view.revision,
          text: "[connection]\nport = 4599\n",
        }),
      });

      expect(response.status).toBe(503);
      const body = (await response.json()) as { code?: string };
      expect(body.code).toBe("configuration_unreadable");
    } finally {
      await host.close();
    }
  });

  it("requires a request ID, so a retried save is the same save", async () => {
    const host = await start();
    try {
      const view = (await (await request(host)).json()) as Record<string, unknown>;
      const response = await request(host, {
        method: "PUT",
        body: JSON.stringify({ expectedRevision: view["revision"], text: "[connection]\nport = 4599\n" }),
      });
      expect(response.status).toBe(400);
    } finally {
      await host.close();
    }
  });
});
