import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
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
  it("creates the runtime directory a first launch has not got yet", async () => {
    // `docs/storage.md` §Runtime directory: `runtime/` "with mode `0700`" is where a host publishes, and on a
    // fresh data root nothing has created it. The shell watches that directory to learn when its own host
    // appears, and `fs.watch` throws `ENOENT` on a path that is not there — so a shell that did not create it
    // would fail to watch the one directory whose changes it is waiting for.
    const parent = await root();
    const directory = join(parent, "runtime");

    await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: directory,
      dataRoot: parent,
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
    });

    const created = await stat(directory);
    expect(created.isDirectory()).toBe(true);
    // The mode is part of the contract, not a detail: another account on the machine must not read it.
    expect(created.mode & 0o777).toBe(0o700);
  });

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
    // A pid outside the range the supported platforms allocate (Linux `kernel.pid_max` tops out at 4194304,
    // macOS `PID_MAX` is 99999). This is an environment fact the assertion depends on, not a proof: a kernel
    // configured past it would make the case fail, which is why the bound is stated here rather than assumed.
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
    const answeredFrom: string[] = [];
    const spawned: { command: string; args: string[]; environment: Record<string, string | undefined> }[] = [];
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      // The handshake is a boundary of its own: the record says where a host is, and this is the only thing
      // that says which host it is (`docs/storage.md` §Runtime directory).
      hello: async (origin) => {
        answeredFrom.push(origin);
        return { instanceId: "instance-started", hostId: "host-1", protocol: { major: 1, minor: 0 } };
      },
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
    // The identity is confirmed at the origin the record names, not at a configured port.
    expect(answeredFrom).toEqual(["http://127.0.0.1:4600"]);
  });

  it("reports no host when the bundled binary cannot be launched", async () => {
    // The failure this has to survive: a bundle built without `Resources/ohara/ohara`, or a data root the
    // process cannot use. `docs/desktop-app.md` §Host discovery and ownership's third case is a launch that
    // started nothing, and an origin nothing listens on would read as a broken host instead of no host.
    //
    // The other way a start produces nothing — a child that runs but never publishes — is bounded by
    // `publication-watch.ts`'s deadline, and that bound is checked there against a logical clock. Reaching it
    // here would mean waiting out real time to re-assert the same rule.
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: await root(),
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => {
        throw Object.assign(new Error("spawn /bundle/ohara ENOENT"), { code: "ENOENT" });
      },
    });

    await expect(runtime.startHost()).rejects.toThrow(/did not publish/);
  });
});
