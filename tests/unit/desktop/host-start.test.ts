import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startHost } from "../../../desktop/src/host-start.js";

/**
 * Starting the host when there is none.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`".
 * `docs/build-and-distribution.md` §Desktop bundle puts that host at `Resources/ohara/ohara`, a
 * Bun-compiled binary beside the workspace it serves. So starting one is launching that file, and the
 * facts to get right are: which data root it runs against, that it is not started beside a live one, and
 * that a start which fails reports nothing rather than an origin nothing listens on.
 */
const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-start-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("starting a host", () => {
  it("runs the bundled binary against the data root the shell reads", async () => {
    // One data root, or the shell reads a directory the host it started never writes: discovery would
    // report no host on a machine where it is running.
    const dataRoot = await root();
    const spawns: { command: string; args: string[]; environment: Record<string, string | undefined> }[] = [];

    const started = startHost({
      binaryPath: "/bundle/Resources/ohara/ohara",
      dataRoot,
      spawn: (command, args, options) => {
        spawns.push({ command, args, environment: options.env });
        return { pid: 1234, on: () => undefined, kill: () => undefined };
      },
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "i-1", pid: 4321 }),
    });

    await expect(started).resolves.toEqual({ origin: "http://127.0.0.1:4520", instanceId: "i-1" });
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.command).toBe("/bundle/Resources/ohara/ohara");
    expect(spawns[0]!.args).toEqual(["serve"]);
    // The environment, not the flag: `OHARA_DATA_ROOT` is the executable's own configuration input, so
    // passing it here is the same resolution the CLI performs.
    expect(spawns[0]!.environment["OHARA_DATA_ROOT"]).toBe(dataRoot);
  });

  it("waits for the endpoint rather than inventing one", async () => {
    // The host picks its port from the document and advances on `EADDRINUSE`, so the origin is the host's
    // answer and not the shell's guess. A start that returned a configured port would present an address
    // the host may not have bound.
    const dataRoot = await root();
    const answers = [undefined, undefined, { origin: "http://127.0.0.1:4531", instanceId: "i-2", pid: 99 }];

    const started = await startHost({
      binaryPath: "/bundle/ohara",
      dataRoot,
      spawn: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
      readPublished: async () => answers.shift(),
      waitMs: 500,
      pollMs: 5,
    });

    expect(started).toEqual({ origin: "http://127.0.0.1:4531", instanceId: "i-2" });
  });

  it("reports nothing when the endpoint never appears", async () => {
    // A binary that failed to start, a data root the process cannot write, a lease another host holds:
    // all of them are "no host", and the next step is the same for each. Returning the intended origin
    // would send every request to a port nothing listens on, which reads as a broken host.
    const dataRoot = await root();

    await expect(startHost({
      binaryPath: "/bundle/ohara",
      dataRoot,
      spawn: () => ({ pid: 1, on: () => undefined, kill: () => undefined }),
      readPublished: async () => undefined,
      waitMs: 60,
      pollMs: 5,
    })).resolves.toBeUndefined();
  });

  it("reports nothing when the binary is missing", async () => {
    // The failure Electron actually has: a bundle built without the host binary. It is a failed start, not
    // an exception that takes the window down with it.
    const dataRoot = await root();

    await expect(startHost({
      binaryPath: "/bundle/ohara",
      dataRoot,
      spawn: () => {
        throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      },
      readPublished: async () => undefined,
      waitMs: 60,
      pollMs: 5,
    })).resolves.toBeUndefined();
  });

  it("does not start a second host while one is published and alive", async () => {
    // §Host discovery and ownership: discovery "never starts a second host while a live lease exists", and
    // this is the other half of that sentence — the start path checks too, because the two can run in
    // either order and a shell that only checked once would start beside a host that appeared in between.
    const dataRoot = await root();
    const spawns: string[] = [];

    const started = await startHost({
      binaryPath: "/bundle/ohara",
      dataRoot,
      spawn: () => {
        spawns.push("spawned");
        return { pid: 1, on: () => undefined, kill: () => undefined };
      },
      readPublished: async () => ({ origin: "http://127.0.0.1:4540", instanceId: "i-3", pid: process.pid }),
      waitMs: 200,
      pollMs: 5,
    });

    // The published host is answered as the host, and nothing was launched beside it.
    expect(started).toEqual({ origin: "http://127.0.0.1:4540", instanceId: "i-3" });
    expect(spawns).toEqual([]);
  });
});
