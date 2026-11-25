import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { inputEditorFor, seedInputs, INPUT_FILENAMES } from "../../../src/host/inputs.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-inputs-route-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function start(dataRoot?: string): Promise<{
  origin: string;
  credential: string;
  dataRoot: string;
  close(): Promise<void>;
}> {
  const dataDirectory = dataRoot ?? (await root());
  // The two files exist from the first run, which is the ordinary case: an input
  // placeholder is written before the reader ever opens the editor.
  seedInputs(dataDirectory);
  const server = new HostServer({
    port: 0,
    control: new ControlService({ readInput: () => "input" }),
    inputs: inputEditorFor(dataDirectory),
  });
  servers.push(server);
  const published = await server.listen();
  return {
    origin: published.origin,
    credential: server.credential,
    dataRoot: dataDirectory,
    async close() {
      await server.close();
    },
  };
}

function request(host: { origin: string; credential: string }, kind: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${host.origin}/api/inputs/${kind}`, {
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
 * `docs/views/workspace-editor.md` §Target routing: `about_me` and `whither` are
 * "whole-file replacement of a user-authored input", owned by the run-lifecycle input contract.
 *
 * §Save and conflict gives the exchange this route has to carry: "A save submits the target's
 * expected revision together with the text. A stale expected revision returns a conflict; the
 * editor keeps the draft, shows the current revision and offers a diff between the draft and the
 * current content." A route that answered only success or failure would leave the editor unable to
 * show what the reader is choosing between, which is why the conflict body carries the current
 * text.
 */
describe("the inputs route", () => {
  it("reads an input with the revision it was loaded at", async () => {
    const host = await start();
    try {
      const response = await request(host, "about-me");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { text: string; revision: string };
      expect(typeof body.text).toBe("string");
      expect(body.revision.length).toBeGreaterThan(0);
    } finally {
      await host.close();
    }
  });

  it("saves when the expected revision is current", async () => {
    const host = await start();
    try {
      const loaded = (await (await request(host, "whither")).json()) as { revision: string };
      const saved = await request(host, "whither", {
        method: "PUT",
        body: JSON.stringify({ expectedRevision: loaded.revision, text: "Ship the parser." }),
      });

      expect(saved.status).toBe(200);
      const body = (await saved.json()) as { revision: string };
      expect(body.revision).not.toBe(loaded.revision);
      expect(await readFile(join(host.dataRoot, INPUT_FILENAMES.whither), "utf8")).toBe("Ship the parser.");
    } finally {
      await host.close();
    }
  });

  it("refuses a stale revision with the current text, not a bare failure", async () => {
    // §Save and conflict: the editor "keeps the draft, shows the current revision and offers a
    // diff". Both the revision and the text are needed for that diff, so the refusal carries both.
    const host = await start();
    try {
      const loaded = (await (await request(host, "about-me")).json()) as { revision: string };
      // Another writer reaches the file between the read and the save.
      await writeFile(join(host.dataRoot, INPUT_FILENAMES.aboutMe), "their words", "utf8");

      const saved = await request(host, "about-me", {
        method: "PUT",
        body: JSON.stringify({ expectedRevision: loaded.revision, text: "my words" }),
      });

      expect(saved.status).toBe(409);
      const body = (await saved.json()) as { code: string; current: { text: string; revision: string } };
      expect(body.code).toBe("input_conflict");
      expect(body.current.text).toBe("their words");
      expect(body.current.revision).not.toBe(loaded.revision);
      // The refused text was not written: a conflict the host reported and then applied anyway
      // would discard the edit it just refused to overwrite.
      expect(await readFile(join(host.dataRoot, INPUT_FILENAMES.aboutMe), "utf8")).toBe("their words");
    } finally {
      await host.close();
    }
  });

  it("refuses a save with no expected revision", async () => {
    // Absent is a claim about the file, not a missing field: the model reads an empty expectation
    // as "there is no file yet", so a request that omits the field entirely must be refused rather
    // than silently treated as the first save — which would overwrite an existing file.
    const host = await start();
    try {
      const response = await request(host, "about-me", {
        method: "PUT",
        body: JSON.stringify({ text: "my words" }),
      });

      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe("malformed_input");
    } finally {
      await host.close();
    }
  });

  it("refuses a kind that is not one of the two inputs", async () => {
    // A route that read any name would be a general file read under the host's authorization.
    const host = await start();
    try {
      expect((await request(host, "secrets")).status).toBe(404);
      expect((await request(host, "../../etc/passwd")).status).toBe(404);
    } finally {
      await host.close();
    }
  });

  it("requires authentication, like every other /api route", async () => {
    const host = await start();
    try {
      const response = await fetch(`${host.origin}/api/inputs/about-me`);
      expect(response.status).toBe(401);
    } finally {
      await host.close();
    }
  });

  it("answers 503 when the host has no inputs store", async () => {
    // A capability that is absent is not a route that does not exist: `docs/host-connection-protocol.md`
    // §HTTP surface makes the distinction, and a client can tell "this host cannot edit inputs" from
    // "this host is not an O'Hara host".
    const dataDirectory = await root();
    const server = new HostServer({ port: 0, control: new ControlService({ readInput: () => "input" }) });
    servers.push(server);
    const published = await server.listen();
    try {
      const response = await fetch(`${published.origin}/api/inputs/about-me`, {
        headers: { authorization: `Bearer ${server.credential}`, origin: published.origin },
      });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code: string }).code).toBe("inputs_unavailable");
    } finally {
      await server.close();
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });
});
