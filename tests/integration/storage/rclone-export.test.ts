import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupService } from "../../../src/storage/backup.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RcloneExporter } from "../../../src/storage/rclone-exporter.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-rclone-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("remote export through a fake rclone", () => {
  it("marks the export failed when the exporter exits non-zero, keeping the local bundle", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const backup = new BackupService(dir, objects);
    const stored = await objects.write(Buffer.from("remote payload"));

    const fakeRclone = join(dir, "rclone");
    await writeFile(fakeRclone, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    await chmod(fakeRclone, 0o700);

    const exporter = new RcloneExporter(fakeRclone, "crypt:ohara");
    const exported = await backup.export({
      destination: "remote",
      databaseCut: 9,
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      consistentCut: true,
      remote: exporter,
    });

    expect(exported.state).toBe("remote_failed");
    expect(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")).toContain('"databaseCut": 9');
  });

  it("marks the export exported when the exporter exits zero", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const backup = new BackupService(dir, objects);
    const stored = await objects.write(Buffer.from("remote payload"));

    const fakeRclone = join(dir, "rclone");
    await writeFile(fakeRclone, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(fakeRclone, 0o700);

    const exporter = new RcloneExporter(fakeRclone, "crypt:ohara");
    const exported = await backup.export({
      destination: "remote",
      databaseCut: 10,
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      consistentCut: true,
      remote: exporter,
    });

    expect(exported.state).toBe("exported");
  });

  it("reports a missing exporter as a failed export rather than throwing", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const backup = new BackupService(dir, objects);
    const stored = await objects.write(Buffer.from("remote payload"));

    const exporter = new RcloneExporter(join(dir, "absent-rclone"), "crypt:ohara");
    const exported = await backup.export({
      destination: "remote",
      databaseCut: 11,
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      consistentCut: true,
      remote: exporter,
    });

    expect(exported.state).toBe("remote_failed");
  });
});
