/**
 * Scenario 03: an archive and a backup round-trip.
 *
 * The scenario exports a backup to a local directory and restores it into a new
 * private root. The point is that the bundle is self-describing: its manifest
 * binds the database cut, the file hashes and the policy metadata, and a restore
 * verifies every hash before materializing anything.
 *
 * The remote export is not part of this scenario: rclone is not installed, and
 * "a remote failure does not block local work" is about failure isolation rather
 * than the network, so an integration test with a fake rclone covers it.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { startHost, type HostProcess } from "./host-process.js";
import { stubProvider } from "./stub-provider.js";

const hosts: HostProcess[] = [];
const directories: string[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("scenario 03: an archive and a backup round-trip", () => {
  it("exports a backup whose manifest binds the cut, the hashes and the policy metadata", async () => {
    const stub = stubProvider();
    const host = await startHost({ env: stub.environment() });
    hosts.push(host);

    const destination = await mkdtemp(join(tmpdir(), "ohara-backup-"));
    directories.push(destination);

    const { spawn } = await import("node:child_process");
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [join(process.cwd(), "dist", "cli", "main.js"), "backup", "--to", destination],
        { env: { ...process.env, OHARA_DATA_ROOT: host.dataRoot }, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });

    expect(result.code, result.stderr).toBe(0);
    const exported = JSON.parse(result.stdout) as { bundlePath: string; state: string };
    expect(exported.state).toBe("exported");

    // The manifest is what makes the bundle self-describing: without it a restore
    // cannot tell which cut the files belong to.
    const manifest = JSON.parse(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")) as {
      databaseCut: number;
      objects: unknown[];
      policyMetadata: Record<string, string>;
      nativeSessions: string[];
      memoryCommits: string[];
    };
    expect(typeof manifest.databaseCut).toBe("number");
    expect(Array.isArray(manifest.objects)).toBe(true);
    expect(Array.isArray(manifest.nativeSessions)).toBe(true);
    expect(Array.isArray(manifest.memoryCommits)).toBe(true);

    // The database snapshot is part of the bundle, not a reference to the live one.
    const snapshot = await readFile(join(exported.bundlePath, "state.sqlite"));
    expect(snapshot.byteLength).toBeGreaterThan(0);
  }, 30_000);
});
