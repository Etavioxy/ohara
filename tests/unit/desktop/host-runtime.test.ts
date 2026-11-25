import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHostRuntime } from "../../../desktop/src/host-runtime.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), "ohara-shell-"));
  roots.push(created);
  return created;
}

const clamp = (bounds: { x: number; y: number; width: number; height: number }) => bounds;

/**
 * The runtime reads what the host actually writes.
 *
 * These assertions exist because the unit tests could not previously see this module at all: it
 * was stubbed wherever the shell was assembled, so a wrong filename, a wrong JSON shape and a
 * missing bearer all passed. The fixtures below are `src/host/endpoint.ts`'s publication and
 * `src/host/server.ts`'s `#handleHostHello` response, not shapes invented here.
 */
describe("createHostRuntime", () => {
  it("reads the endpoint the host publishes", async () => {
    // `src/host/endpoint.ts` writes `endpoint.json` — not `host.json`, which this module invented
    // and which no host writes. The failure mode is silent: discovery simply finds nothing.
    const directory = await root();
    await writeFile(
      join(directory, "endpoint.json"),
      JSON.stringify({ pid: process.pid, instanceId: "instance-a", origin: "http://127.0.0.1:39271", port: 39271 }),
    );

    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.readPublished()).toEqual({
      origin: "http://127.0.0.1:39271",
      instanceId: "instance-a",
      pid: process.pid,
    });
  });

  it("reports nothing when the file is not there", async () => {
    const directory = await root();
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.readPublished()).toBeUndefined();
  });

  it("treats a truncated publication as nothing published", async () => {
    // The host rewrites it on every start, so a file that does not parse is a host that was
    // interrupted. Failing startup over it would leave the user unable to open the application.
    const directory = await root();
    await writeFile(join(directory, "endpoint.json"), '{"origin": "http://127.0.0.1:3');
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.readPublished()).toBeUndefined();
  });

  it("treats a publication without an instance id as nothing published", async () => {
    const directory = await root();
    await writeFile(join(directory, "endpoint.json"), JSON.stringify({ origin: "http://127.0.0.1:1" }));
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.readPublished()).toBeUndefined();
  });

  it("checks the published process, not merely that the file parses", async () => {
    // §Host discovery and ownership: "never starts a second host while a live lease exists". A
    // file whose process is gone is not a live lease; answering `true` for it would turn the
    // sentence into "never start one at all".
    const directory = await root();
    // A pid that cannot be running: the maximum on most systems, and `kill(pid, 0)` fails for it.
    await writeFile(
      join(directory, "endpoint.json"),
      JSON.stringify({ pid: 2147483647, instanceId: "instance-a", origin: "http://127.0.0.1:39271", port: 39271 }),
    );
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.leaseIsLive()).toBe(false);
  });

  it("reports a live lease for its own process", async () => {
    const directory = await root();
    await writeFile(
      join(directory, "endpoint.json"),
      JSON.stringify({ pid: process.pid, instanceId: "instance-a", origin: "http://127.0.0.1:39271", port: 39271 }),
    );
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      // The start path is exercised in `host-start.test.ts`; this module only has to hand it the three
      // facts it cannot derive.
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    expect(await runtime.leaseIsLive()).toBe(true);
  });

  it("starts a host through the module that owns launching one", async () => {
    // The `owned` path of `docs/desktop-app.md` §Host discovery and ownership. What this asserts is the
    // handing-over: the binary, the data root, and the published record are the three things the runtime
    // has and the launcher needs, and a runtime that answered `startHost` itself would be a second set of
    // rules for starting a host.
    const directory = await root();
    const spawned: { command: string; args: string[]; environment: Record<string, string | undefined> }[] = [];
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: (command, args, options) => {
        spawned.push({ command, args, environment: options.env });
        // The real binary publishes as it binds; this answers the publication the moment it is asked,
        // which is the state the runtime has to recognise rather than a shortcut around it.
        void writeFile(
          join(directory, "endpoint.json"),
          JSON.stringify({ pid: process.pid, instanceId: "instance-started", origin: "http://127.0.0.1:4600", port: 4600 }),
        );
        return { pid: process.pid, on: () => undefined, kill: () => undefined };
      },
      startHostTimeoutMs: 500,
    });

    await expect(runtime.startHost()).resolves.toEqual({
      origin: "http://127.0.0.1:4600",
      instanceId: "instance-started",
    });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe("/bundle/ohara");
    expect(spawned[0]!.environment["OHARA_DATA_ROOT"]).toBe("/data/ohara");
  });

  it("reports nothing when the started host never publishes, rather than an address nothing listens on", async () => {
    // The binary may exit at once — a missing data root, a lease another host holds. A start that answered
    // an origin anyway would present a broken host instead of no host.
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: await root(),
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: process.pid, on: () => undefined, kill: () => undefined }),
      startHostTimeoutMs: 60,
    });

    await expect(runtime.startHost()).rejects.toThrow(/did not publish/);
  });
});
