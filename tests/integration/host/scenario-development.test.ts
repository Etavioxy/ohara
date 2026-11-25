import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostServer } from "../../../src/host/server.js";
import { ScenarioKernel } from "../../../src/scenarios/scenario-kernel.js";
import { ControlService } from "../../../src/run/control.js";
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

describe("optional local scenario control over normal host authentication", () => {
  it("does not install a hidden scenario on an ordinary host", async () => {
    const server = new HostServer({ port: 0, control: new ControlService({ readInput: () => undefined }) });
    servers.push(server);
    const endpoint = await server.listen();
    try {
      const response = await fetch(`${endpoint.origin}/api/development/scenario`, {
        headers: { authorization: `Bearer ${server.credential}` },
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "scenario_controller_unavailable" });
    } finally {
      await server.close();
    }
  });

  it("runs a real kernel step and rejects unauthenticated requests and unknown escape-hatch fields", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-scenario-http-"));
    roots.push(root);
    const kernel = await ScenarioKernel.open({ root, packId: "recursive-work", seed: "fixed" });
    const server = new HostServer({
      port: 0, control: kernel.control, store: kernel.store,
      development: {
        describe: () => kernel.describe(),
        async execute(command) {
          if (command.kind !== "step") throw new Error("unsupported fixture command");
          await kernel.step();
          return kernel.describe();
        },
      },
    });
    servers.push(server);
    const endpoint = await server.listen();
    try {
      const url = `${endpoint.origin}/api/development/scenario`;
      expect((await fetch(url)).status).toBe(401);
      const headers = { authorization: `Bearer ${server.credential}`, origin: endpoint.origin, "content-type": "application/json" };
      const initial = await fetch(url, { headers });
      expect(initial.status).toBe(200);
      expect(await initial.json()).toMatchObject({ source: "scripted-session", position: 0 });

      const wrongOrigin = await fetch(url, { method: "POST", headers: { ...headers, origin: "http://untrusted.invalid" }, body: JSON.stringify({ kind: "step" }) });
      expect(wrongOrigin.status).toBe(403);
      expect(kernel.describe().position).toBe(0);
      const stepped = await fetch(url, { method: "POST", headers, body: JSON.stringify({ kind: "step" }) });
      expect(stepped.status).toBe(200);
      expect(await stepped.json()).toMatchObject({ source: "scripted-session", position: 1 });
      const escaped = await fetch(url, { method: "POST", headers, body: JSON.stringify({ kind: "reset", root: "/private/data" }) });
      expect(escaped.status).toBe(400);
      expect(kernel.describe().position).toBe(1);
    } finally {
      await server.close();
      await kernel.close();
      if (!root.startsWith(join(tmpdir(), "ohara-scenario-http-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);
});
