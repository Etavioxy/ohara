import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { processIsAlive, publicationIsLive, readPublishedFrom } from "../../../desktop/src/endpoint-file.js";

/**
 * Reading the record a host publishes, and deciding whether it still holds.
 *
 * `docs/storage.md` §Runtime directory types the record as `{ pid, instanceId, origin, port }` and says "a
 * reader must therefore check that the recorded `pid` is still running", adding that when the named process is
 * gone "the record counts as absent rather than as a reusable host".
 *
 * Both halves matter, and the second is the one a type alone cannot give: `kill(0, 0)` addresses the caller's
 * own process group and `kill(-1, 0)` every process the caller may signal. A record naming one of those would
 * pass a liveness check written as "call `kill` and see whether it throws", so the reader refuses a pid that
 * is not a process before any such call exists.
 */
const directories: string[] = [];

async function runtimeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-endpoint-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("reading the published record", () => {
  it("answers what the host writes", async () => {
    // `src/host/endpoint.ts` writes `runtimeRecord` with these four fields and nothing else.
    const directory = await runtimeDirectory();
    await writeFile(
      join(directory, "endpoint.json"),
      JSON.stringify({ pid: 4242, instanceId: "instance-1", origin: "http://127.0.0.1:4511", port: 4511 }),
    );

    await expect(readPublishedFrom(directory)).resolves.toEqual({
      origin: "http://127.0.0.1:4511",
      instanceId: "instance-1",
      pid: 4242,
    });
  });

  it("answers nothing when the record names no process", async () => {
    // The pid is the only field that says whether the record still holds. Without it the record is not a
    // publication, and reading it as one is the leftover-treated-as-live mistake §Runtime directory names.
    const directory = await runtimeDirectory();
    await writeFile(join(directory, "endpoint.json"), JSON.stringify({ instanceId: "i", origin: "http://127.0.0.1:1" }));

    await expect(readPublishedFrom(directory)).resolves.toBeUndefined();
  });

  it("answers nothing for the pids that are not processes", async () => {
    // Zero is the caller's process group rather than a process, and a negative pid is a group or "everything".
    // A host writes `process.pid`, so a record naming one of these was not written by a host — and treating it
    // as live would authorize a bearer for an origin nothing published.
    for (const pid of [0, -1, -4242, 1.5]) {
      const directory = await runtimeDirectory();
      await writeFile(
        join(directory, "endpoint.json"),
        JSON.stringify({ pid, instanceId: "instance-1", origin: "http://127.0.0.1:4511", port: 4511 }),
      );

      await expect(readPublishedFrom(directory), `pid ${pid}`).resolves.toBeUndefined();
    }
  });

  it("answers nothing for a truncated or unparseable record", async () => {
    // The host rewrites the file on every start, so a half-written one is an interrupted host rather than a
    // reason to fail startup.
    const truncated = await runtimeDirectory();
    await writeFile(join(truncated, "endpoint.json"), '{"origin": "http://127.0.0.1:3');
    await expect(readPublishedFrom(truncated)).resolves.toBeUndefined();

    const notJson = await runtimeDirectory();
    await writeFile(join(notJson, "endpoint.json"), "not a record");
    await expect(readPublishedFrom(notJson)).resolves.toBeUndefined();
  });

  it("answers nothing when no record is there", async () => {
    await expect(readPublishedFrom(await runtimeDirectory())).resolves.toBeUndefined();
  });
});

describe("whether a published process is still there", () => {
  it("sees this process", () => {
    // A real pid that is certainly running, so the check is exercised against the operating system rather than
    // against a stub. `process.pid` is what the host writes.
    expect(processIsAlive(process.pid)).toBe(true);
  });

  it("does not see a pid above the range the platform allocates", () => {
    // The bound is a platform fact the assertion depends on, stated rather than assumed: Linux's
    // `kernel.pid_max` tops out at 4194304 and macOS's `PID_MAX` is 99999, so neither can allocate this value.
    // A kernel configured past it would defeat the case, which is why it is named here.
    expect(processIsAlive(2147483647)).toBe(false);
  });

  it("refuses the pids that address groups rather than processes", () => {
    // These are the values a `kill(pid, 0)` would answer "yes" to most reliably, and the reason the guard is
    // before the call rather than after it.
    expect(processIsAlive(0)).toBe(false);
    expect(processIsAlive(-1)).toBe(false);
    expect(processIsAlive(-4242)).toBe(false);
  });

  it("answers for a record through the same predicate", () => {
    expect(publicationIsLive({ origin: "http://127.0.0.1:1", instanceId: "i", pid: process.pid })).toBe(true);
    // The same value as above, for the same reason: it is outside the range either platform can allocate.
    expect(publicationIsLive({ origin: "http://127.0.0.1:1", instanceId: "i", pid: 2147483647 })).toBe(false);
  });
});
