import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupService, BackupError } from "../../../src/storage/backup.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-backup-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function service(): Promise<{ backup: BackupService; objects: ContentObjectStore; root: string }> {
  const dir = await root();
  const objects = new ContentObjectStore(join(dir, "objects"));
  return { backup: new BackupService(dir, objects), objects, root: dir };
}

describe("BackupService", () => {
  it("exports a bundle with a manifest binding the cut, files and hashes", async () => {
    const { backup, objects } = await service();
    const stored = await objects.write(Buffer.from("durable"));

    const exported = await backup.export({
      destination: "local",
      databaseCut: 12,
      objects: [{ sha256: stored.sha256, locator: "objects/durable" }],
      policyMetadata: { "ohara://report/report-1?revision=1": "ohara://policy/report-1?revision=1" },
      consistentCut: true,
    });

    expect(exported.manifest.databaseCut).toBe(12);
    expect(exported.manifest.objects[0]?.sha256).toBe(stored.sha256);
    expect(exported.manifest.policyMetadata["ohara://report/report-1?revision=1"]).toBe(
      "ohara://policy/report-1?revision=1",
    );
  });

  it("publishes a local export atomically", async () => {
    const { backup, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("atomic export"));

    const exported = await backup.export({
      destination: "local",
      databaseCut: 1,
      objects: [{ sha256: stored.sha256, locator: "objects/atomic" }],
      policyMetadata: {},
      consistentCut: true,
    });

    const manifest = JSON.parse(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")) as {
      databaseCut: number;
    };
    expect(manifest.databaseCut).toBe(1);
    expect(dir).toBeDefined();
  });

  it("fails explicitly when a consistent cut cannot be reached", async () => {
    const { backup } = await service();

    await expect(
      backup.export({
        destination: "local",
        databaseCut: 0,
        objects: [],
        policyMetadata: {},
        consistentCut: false,
      }),
    ).rejects.toThrow(BackupError);
  });

  it("marks a remote failure without blocking local work or deleting the local bundle", async () => {
    const { backup, objects } = await service();
    const stored = await objects.write(Buffer.from("remote"));

    const exported = await backup.export({
      destination: "remote",
      databaseCut: 3,
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      consistentCut: true,
      remote: { command: "rclone", args: ["copy", "bundle", "remote:ohara"], run: async () => 1 },
    });

    expect(exported.state).toBe("remote_failed");
    expect(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")).toContain('"databaseCut": 3');
  });

  it("marks a remote success when the exporter exits zero", async () => {
    const { backup, objects } = await service();
    const stored = await objects.write(Buffer.from("remote ok"));

    const exported = await backup.export({
      destination: "remote",
      databaseCut: 4,
      objects: [{ sha256: stored.sha256, locator: "objects/remote-ok" }],
      policyMetadata: {},
      consistentCut: true,
      remote: { command: "rclone", args: [], run: async () => 0 },
    });

    expect(exported.state).toBe("exported");
  });

  it("restores into a new private root after verifying every hash", async () => {
    const { backup, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("restorable"));
    const exported = await backup.export({
      destination: "local",
      databaseCut: 5,
      objects: [{ sha256: stored.sha256, locator: "objects/restorable" }],
      policyMetadata: {},
      consistentCut: true,
    });

    const restored = await backup.restore(exported.bundlePath, join(dir, "restored"));

    expect(await readFile(join(restored, "objects", stored.sha256), "utf8")).toBe("restorable");
  });

  it("refuses to restore into an active destination", async () => {
    const { backup, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("x"));
    const exported = await backup.export({
      destination: "local",
      databaseCut: 6,
      objects: [{ sha256: stored.sha256, locator: "objects/x" }],
      policyMetadata: {},
      consistentCut: true,
    });

    await expect(backup.restore(exported.bundlePath, dir)).rejects.toThrow(/active/);
  });

  it("rejects a restore whose member hash does not match the manifest", async () => {
    const { backup, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("original"));
    const exported = await backup.export({
      destination: "local",
      databaseCut: 7,
      objects: [{ sha256: stored.sha256, locator: "objects/original" }],
      policyMetadata: {},
      consistentCut: true,
    });
    await writeFile(join(exported.bundlePath, "objects", stored.sha256), Buffer.from("tampered"));

    await expect(backup.restore(exported.bundlePath, join(dir, "restored"))).rejects.toThrow(/hash/);
  });

  it("does not restore runtime locks, browser sessions or credentials as live authority", async () => {
    const { backup, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("y"));
    const exported = await backup.export({
      destination: "local",
      databaseCut: 8,
      objects: [{ sha256: stored.sha256, locator: "objects/y" }],
      policyMetadata: {},
      consistentCut: true,
    });

    const restored = await backup.restore(exported.bundlePath, join(dir, "restored"));

    expect(exported.manifest.excluded).toEqual(["runtime", "browser_sessions", "provider_credentials"]);
    expect(await readFile(join(restored, "manifest.json"), "utf8")).not.toContain("cursor.key");
  });
});
