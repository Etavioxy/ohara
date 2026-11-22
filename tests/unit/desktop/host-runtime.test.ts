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
    });

    expect(await runtime.leaseIsLive()).toBe(true);
  });

  it("refuses to start a host, so a silent second one cannot happen", async () => {
    // Starting a host is an explicit action this build does not perform; a caller that has not
    // wired one gets a failure rather than an execution that looks like it started something.
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      runtimeDirectory: await root(),
    });

    await expect(runtime.startHost()).rejects.toThrow(/starts no host/);
  });
});
