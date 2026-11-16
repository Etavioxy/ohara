import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupService, type BackupSources } from "../../../src/storage/backup.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-backup-payloads-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A host with one session file and nothing else; the payloads are what matter here. */
function sources(directory: string): BackupSources {
  return {
    async snapshotDatabase(destination) {
      await writeEmptyDatabase(destination);
    },
    async nativeSessionFiles() {
      return [];
    },
    async memoryCommitFiles() {
      return [];
    },
  };
}

async function writeEmptyDatabase(destination: string): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await mkdir(join(destination, ".."), { recursive: true });
  // A file with a byte length is all `#databaseCut` reads; the real snapshot comes from
  // SQLite's own backup API.
  await writeFile(destination, "sqlite-cut");
}

/**
 * `docs/storage.md`: the bundle "copies immutable objects, native sessions and reachable
 * Memory commits… A manifest binds the database cut, files, hashes and policy metadata."
 *
 * The command assembled this with `objects: []` and `policyMetadata: {}`, so every bundle
 * carried a manifest that claimed completeness and no payloads: a backup that restores
 * nothing and reports success. `ContentObjectStore.list` is the enumeration that fills it,
 * and this check proves the two fit together — a listing that the service then fails to
 * copy would still leave the bundle empty.
 */
describe("a bundle's payloads", () => {
  it("carries every stored object the manifest names", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const first = await objects.write(Buffer.from("first payload"));
    const second = await objects.write(Buffer.from("second payload"));
    const listed = await objects.list();

    const service = new BackupService(dir, objects, async () => true);
    const exported = await service.export({
      destination: "local",
      outputDirectory: join(dir, "out"),
      objects: listed,
      policyMetadata: { revision: "policy-1@2" },
      sources: sources(dir),
    });

    // The manifest names them, and the bytes are actually in the bundle: a manifest
    // without the files is the backup that restores nothing.
    expect(exported.manifest.objects.map((object) => object.sha256).sort()).toEqual(
      [first.sha256, second.sha256].sort(),
    );
    const copied = await readdir(join(exported.bundlePath, "objects"));
    expect(copied.sort()).toEqual([first.sha256, second.sha256].sort());
    expect(await readFile(join(exported.bundlePath, "objects", first.sha256), "utf8")).toBe("first payload");
    // The policy fingerprint is in the manifest for the same reason: a restore has to know
    // which authorization state the cut belonged to.
    expect(exported.manifest.policyMetadata).toEqual({ revision: "policy-1@2" });
  });
});
