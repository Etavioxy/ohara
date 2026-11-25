import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { createHostRuntime } from "../../../desktop/src/host-runtime.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), "ohara-stop-"));
  roots.push(created);
  return created;
}

const clamp = (bounds: { x: number; y: number; width: number; height: number }) => bounds;

/**
 * Stopping the host, from the only side that may.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "Quitting the application and stopping the
 * host are separate actions." The stop action has a rule (`planStopHost`) and had no way to reach a
 * process: the runtime started a child and dropped the handle, so nothing could end the host even
 * when the rule permitted it. These cases drive the handle.
 */
describe("stopping the host this shell started", () => {
  async function runtimeWithNoChild(killed: string[]) {
    return await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      hello: async () => ({ instanceId: "instance-started", hostId: "host-1", protocol: { major: 1, minor: 0 } }),
      runtimeDirectory: await root(),
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => ({
        pid: process.pid,
        on: () => undefined,
        kill: () => void killed.push("child"),
      }),
      startHostTimeoutMs: 500,
    });
  }

  it("kills the child it launched", async () => {
    const directory = await root();
    const killed: string[] = [];
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      hello: async () => ({ instanceId: "instance-started", hostId: "host-1", protocol: { major: 1, minor: 0 } }),
      runtimeDirectory: directory,
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => {
        void writeFile(
          join(directory, "endpoint.json"),
          JSON.stringify({ pid: process.pid, instanceId: "instance-started", origin: "http://127.0.0.1:4600", port: 4600 }),
        );
        return { pid: process.pid, on: () => undefined, kill: () => void killed.push("child") };
      },
      startHostTimeoutMs: 500,
    });

    await runtime.startHost();
    await expect(runtime.stopHost()).resolves.toBe(true);
    expect(killed).toEqual(["child"]);
  });

  it("stops nothing when it started nothing", async () => {
    // A shell that attached to another client's host has no child to end. This is the same fact
    // `planStopHost` refuses on, stated where the process handle is: answering `true` here would
    // report a stop that never happened.
    const killed: string[] = [];
    const runtime = await runtimeWithNoChild(killed);

    await expect(runtime.stopHost()).resolves.toBe(false);
    expect(killed).toEqual([]);
  });

  it("does not kill the same child twice", async () => {
    // A second stop is a second request for a host that is already gone. Killing again would signal
    // a pid the operating system has since reused.
    const directory = await root();
    const killed: string[] = [];
    const runtime = await createHostRuntime({
      clampBounds: clamp,
      displays: () => [],
      discoverHost: async () => undefined,
      hello: async () => ({ instanceId: "instance-started", hostId: "host-1", protocol: { major: 1, minor: 0 } }),
      runtimeDirectory: directory,
      dataRoot: "/data/ohara",
      hostBinaryPath: "/bundle/ohara",
      spawnHost: () => {
        void writeFile(
          join(directory, "endpoint.json"),
          JSON.stringify({ pid: process.pid, instanceId: "instance-started", origin: "http://127.0.0.1:4600", port: 4600 }),
        );
        return { pid: process.pid, on: () => undefined, kill: () => void killed.push("child") };
      },
      startHostTimeoutMs: 500,
    });

    await runtime.startHost();
    await runtime.stopHost();
    await expect(runtime.stopHost()).resolves.toBe(false);
    expect(killed).toEqual(["child"]);
  });
});
