import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupService, type BackupSources } from "../../../src/storage/backup.js";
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

async function harness(): Promise<{
  backup: BackupService;
  objects: ContentObjectStore;
  sources: BackupSources;
  root: string;
}> {
  const dir = await root();
  const objects = new ContentObjectStore(join(dir, "objects"));
  const sources: BackupSources = {
    async snapshotDatabase(destination) {
      await writeFile(destination, "snapshot");
    },
    async nativeSessionFiles() {
      return [];
    },
    async memoryCommitFiles() {
      return [];
    },
  };
  return { backup: new BackupService(dir, objects, async () => true), objects, sources, root: dir };
}

describe("remote export through a fake rclone", () => {
  it("marks the export failed when the exporter exits non-zero, keeping the local bundle", async () => {
    const { backup, objects, sources } = await harness();
    const stored = await objects.write(Buffer.from("remote payload"));

    const fakeRclone = join(await root(), "rclone");
    await writeFile(fakeRclone, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    await chmod(fakeRclone, 0o700);

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      sources,
      remote: new RcloneExporter(fakeRclone, "crypt:ohara"),
    });

    expect(exported.state).toBe("remote_failed");
    expect(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")).toContain('"objects"');
  });

  it("marks the export exported when the exporter exits zero", async () => {
    const { backup, objects, sources } = await harness();
    const stored = await objects.write(Buffer.from("remote payload"));

    const fakeRclone = join(await root(), "rclone");
    await writeFile(fakeRclone, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(fakeRclone, 0o700);

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      sources,
      remote: new RcloneExporter(fakeRclone, "crypt:ohara"),
    });

    expect(exported.state).toBe("exported");
  });

  it("reports a missing exporter as a failed export rather than throwing", async () => {
    const { backup, objects, sources, root: dir } = await harness();
    const stored = await objects.write(Buffer.from("remote payload"));

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      sources,
      remote: new RcloneExporter(join(dir, "absent-rclone"), "crypt:ohara"),
    });

    expect(exported.state).toBe("remote_failed");
  });

  it("passes the bundle path as the export source", async () => {
    const { backup, objects, sources, root: dir } = await harness();
    const stored = await objects.write(Buffer.from("remote payload"));
    const record = join(dir, "argv.txt");

    const fakeRclone = join(dir, "rclone");
    await writeFile(fakeRclone, `#!/bin/sh\necho "$@" > ${record}\nexit 0\n`, { mode: 0o700 });
    await chmod(fakeRclone, 0o700);

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      sources,
      remote: new RcloneExporter(fakeRclone, "crypt:ohara"),
    });

    const argv = await readFile(record, "utf8");
    expect(argv).toContain(exported.bundlePath);
    expect(argv.trim().split(" ")).not.toContain(".");
  });
});
