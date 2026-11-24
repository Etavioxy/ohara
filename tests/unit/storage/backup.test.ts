import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupService, BackupError, type BackupSources } from "../../../src/storage/backup.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { HostBackupSources } from "../../../src/storage/host-backup-sources.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { MemoryStore } from "../../../src/memory/store.js";

const roots: string[] = [];
const stores: ExecutionStore[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-backup-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Both halves are resources this fixture created: a database handle left open
  // outlives the directory removal and keeps the file descriptor alive.
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  backup: BackupService;
  objects: ContentObjectStore;
  root: string;
  sources: BackupSources;
}

async function service(options: { settled?: boolean } = {}): Promise<Harness> {
  const dir = await root();
  const objects = new ContentObjectStore(join(dir, "objects"));
  const sessionFile = join(dir, "session.jsonl");
  const memoryFile = join(dir, "memory-commit");
  await writeFile(sessionFile, '{"type":"session"}\n');
  await writeFile(memoryFile, "commit");

  const sources: BackupSources = {
    async snapshotDatabase(destination) {
      await writeFile(destination, "sqlite-snapshot");
    },
    async nativeSessionFiles() {
      return [sessionFile];
    },
    async memoryCommitFiles() {
      return [memoryFile];
    },
  };

  return {
    backup: new BackupService(dir, objects, async () => options.settled ?? true),
    objects,
    root: dir,
    sources,
  };
}

describe("BackupService", () => {
  it("exports a bundle with a manifest binding the cut, files, hashes and policy metadata", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("durable"));

    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/durable" }],
      policyMetadata: { "ohara://report/report-1?revision=1": "ohara://policy/report-1?revision=1" },
      sources,
    });

    expect(exported.manifest.objects[0]?.sha256).toBe(stored.sha256);
    expect(exported.manifest.policyMetadata["ohara://report/report-1?revision=1"]).toBe(
      "ohara://policy/report-1?revision=1",
    );
    expect(exported.manifest.databaseCut).toBeGreaterThan(0);
  });

  it("carries the SQLite snapshot, native sessions and Memory commits", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("durable"));

    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/durable" }],
      policyMetadata: {},
      sources,
    });

    expect(await readFile(join(exported.bundlePath, "state.sqlite"), "utf8")).toBe("sqlite-snapshot");
    expect(exported.manifest.nativeSessions).toHaveLength(1);
    expect(exported.manifest.memoryCommits).toHaveLength(1);
  });

  it("fails explicitly when the host cannot reach a consistent cut", async () => {
    const { backup, objects, sources } = await service({ settled: false });
    const stored = await objects.write(Buffer.from("x"));

    await expect(
      backup.export({
        destination: "local",
        objects: [{ sha256: stored.sha256, locator: "objects/x" }],
        policyMetadata: {},
        sources,
      }),
    ).rejects.toThrow(BackupError);
  });

  it("publishes a local export atomically", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("atomic export"));

    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/atomic" }],
      policyMetadata: {},
      sources,
    });

    const manifest = JSON.parse(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")) as {
      objects: unknown[];
    };
    expect(manifest.objects).toHaveLength(1);
    // No staging directory survives a successful export.
    await expect(readFile(`${exported.bundlePath}.staging/manifest.json`, "utf8")).rejects.toThrow();
  });

  it("marks a remote failure without blocking local work or deleting the local bundle", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("remote"));

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote" }],
      policyMetadata: {},
      sources,
      remote: { command: "rclone", args: ["copy"], run: async () => 1 },
    });

    expect(exported.state).toBe("remote_failed");
    expect(await readFile(join(exported.bundlePath, "manifest.json"), "utf8")).toContain('"objects"');
  });

  it("marks a remote success when the exporter exits zero", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("remote ok"));

    const exported = await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote-ok" }],
      policyMetadata: {},
      sources,
      remote: { command: "rclone", args: [], run: async () => 0 },
    });

    expect(exported.state).toBe("exported");
  });

  it("passes the bundle path to the remote exporter rather than the process directory", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("remote path"));
    let received = "";

    await backup.export({
      destination: "remote",
      objects: [{ sha256: stored.sha256, locator: "objects/remote-path" }],
      policyMetadata: {},
      sources,
      remote: {
        command: "rclone",
        args: [],
        run: async (bundlePath) => {
          received = bundlePath;
          return 0;
        },
      },
    });

    expect(received).toContain("backup-");
    expect(received).not.toBe(".");
  });

  it("restores into a new private root after verifying every hash", async () => {
    const { backup, objects, sources, root: dir } = await service();
    const stored = await objects.write(Buffer.from("restorable"));
    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/restorable" }],
      policyMetadata: {},
      sources,
    });

    const restored = await backup.restore(exported.bundlePath, join(dir, "restored"));

    expect(await readFile(join(restored, "objects", stored.sha256), "utf8")).toBe("restorable");
    expect(await readFile(join(restored, "state.sqlite"), "utf8")).toBe("sqlite-snapshot");
  });

  it("refuses to restore into an active destination", async () => {
    const { backup, objects, sources, root: dir } = await service();
    const stored = await objects.write(Buffer.from("x"));
    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/x" }],
      policyMetadata: {},
      sources,
    });

    await expect(backup.restore(exported.bundlePath, dir)).rejects.toThrow(/active/);
  });

  it("rejects a restore whose member hash does not match the manifest", async () => {
    const { backup, objects, sources, root: dir } = await service();
    const stored = await objects.write(Buffer.from("original"));
    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/original" }],
      policyMetadata: {},
      sources,
    });
    await writeFile(join(exported.bundlePath, "objects", stored.sha256), Buffer.from("tampered"));

    await expect(backup.restore(exported.bundlePath, join(dir, "restored"))).rejects.toThrow(/hash/);
  });

  it("does not restore runtime locks, browser sessions or credentials as live authority", async () => {
    const { backup, objects, sources } = await service();
    const stored = await objects.write(Buffer.from("y"));
    const exported = await backup.export({
      destination: "local",
      objects: [{ sha256: stored.sha256, locator: "objects/y" }],
      policyMetadata: {},
      sources,
    });

    // `docs/storage.md` §Layout and ownership names each one: `secrets/` for a credential, `toolset/`
    // because "a bundle migrates between machines, and an executable filing describes only the
    // machine it was written on", and `runtime/` for the lease and cursors this host alone holds.
    expect(exported.manifest.excluded).toEqual(["runtime", "browser_sessions", "provider_credentials", "toolset"]);
    await expect(readFile(join(exported.bundlePath, "runtime", "cursor.key"), "utf8")).rejects.toThrow();
  });
});

describe("backup of the Memory repository", () => {
  it("carries the reachable Memory commits as a bundle a restore can rebuild from", async () => {
    // `docs/storage.md` §Storage Extension and backup: the bundle copies "reachable
    // Memory commits". The Memory repository is a bare Git repository, so its
    // documents are blobs, not `.md` files beside the database.
    const directory = await root();
    const memoryDirectory = join(directory, "memory");
    await mkdir(memoryDirectory, { recursive: true });
    await promisify(execFile)("git", ["init", "--bare", memoryDirectory]);
    // One reachable commit, written the way the Memory repository writes one.
    const git = promisify(execFile);
    const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const commitResult = await git("git", [
      "-C",
      memoryDirectory,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit-tree",
      emptyTree,
      "-m",
      "initial",
    ]);
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/heads/main", commitResult.stdout.trim()]);

    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const sources = new HostBackupSources({ store, sessionsDirectory: join(directory, "sessions"), memoryDirectory });
    const files = await sources.memoryCommitFiles();
    try {
      // One bundle, not a list of documents that does not exist.
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/memory\.bundle$/);
    } finally {
      // The staging directory is the source's own resource; a test that asks for
      // the file owns its removal.
      await sources.release();
    }
  });
});

describe("Memory repository round trip", () => {
  it("rebuilds a readable Memory repository from the restored bundle", async () => {
    // `docs/storage.md` §Storage Extension and backup: the bundle copies reachable
    // Memory commits and restore verifies every member "into a new private root".
    // A restored repository has to be a repository, not a file where one is
    // expected.
    const directory = await root();
    const memoryDirectory = join(directory, "memory");
    await promisify(execFile)("git", ["init", "--bare", memoryDirectory]);
    const git = promisify(execFile);
    const writer = new MemoryStore({ repositoryDirectory: memoryDirectory, authorize: () => true });
    await writer.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "first",
    });

    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const sources = new HostBackupSources({ store, sessionsDirectory: join(directory, "sessions"), memoryDirectory });
    const service = new BackupService(join(directory, "data"), new ContentObjectStore(join(directory, "objects")), async () => true);

    const exported = await service.export({
      destination: "local",
      objects: [],
      policyMetadata: {},
      sources,
    });
    const restored = await service.restore(exported.bundlePath, join(directory, "restored"));

    // The restored repository answers the same commit.
    const listing = await git("git", ["-C", join(restored, "memory"), "rev-list", "--all"]);
    expect(listing.stdout.trim().split("\n").filter((line) => line.length > 0)).toHaveLength(1);
  });
});

describe("restore refuses unsafe members", () => {
  it("refuses a manifest member that escapes the destination", async () => {
    // `docs/storage.md` §Storage Extension and backup: "Absolute paths, traversal
    // and links are rejected." A manifest is bundle data, so a member name is
    // untrusted.
    const directory = await root();
    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const objects = new ContentObjectStore(join(directory, "objects"));
    const service = new BackupService(join(directory, "data"), objects, async () => true);

    const sessions = join(directory, "sessions");
    await mkdir(sessions, { recursive: true });
    const sessionFile = join(sessions, "0.jsonl");
    await writeFile(sessionFile, "{}\n");

    const sources: BackupSources = {
      // A no-op snapshot: this test is about member names, not the database cut.
      snapshotDatabase: async (snapshotPath) => {
        await writeFile(snapshotPath, "");
      },
      nativeSessionFiles: async () => [sessionFile],
      memoryCommitFiles: async () => [],
    };
    const exported = await service.export({ destination: "local", objects: [], policyMetadata: {}, sources });

    // Rewrite the manifest so one member names a path outside the bundle.
    const manifestPath = join(exported.bundlePath, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { nativeSessions: string[] };
    manifest.nativeSessions = ["../../escaped.jsonl"];
    await writeFile(manifestPath, JSON.stringify(manifest));

    await expect(service.restore(exported.bundlePath, join(directory, "restored"))).rejects.toThrow(/escapes its root/);
  });
});

describe("export releases its source's staging", () => {
  it("leaves no staging directory behind after a successful export", async () => {
    // A source hands the export a file it had to materialize, so it owns that
    // file's lifetime. A staging directory nobody removes grows with every export.
    const directory = await root();
    const memoryDirectory = join(directory, "memory");
    await promisify(execFile)("git", ["init", "--bare", memoryDirectory]);
    // A bare repository with no ref has nothing to bundle, so this writes one
    // commit the way the Memory repository does.
    const git = promisify(execFile);
    const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const commitResult = await git("git", [
      "-C", memoryDirectory, "-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", emptyTree, "-m", "initial",
    ]);
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/heads/main", commitResult.stdout.trim()]);
    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const sources = new HostBackupSources({
      store,
      sessionsDirectory: join(directory, "sessions"),
      memoryDirectory,
    });
    const service = new BackupService(join(directory, "data"), new ContentObjectStore(join(directory, "objects")), async () => true);

    // Counting before and after measures this export, not whatever an earlier
    // process left in the shared temporary directory.
    const stagingDirectories = async (): Promise<string[]> =>
      (await readdir(tmpdir())).filter((entry) => entry.startsWith("ohara-memory-bundle-"));
    const before = await stagingDirectories();

    const exported = await service.export({ destination: "local", objects: [], policyMetadata: {}, sources });

    // The bundle carries the member, and the staging the source created for it is
    // gone: a leak would grow with every export.
    expect(existsSync(join(exported.bundlePath, "memory", "0.bundle"))).toBe(true);
    const after = await stagingDirectories();
    expect(after).toEqual(before);
  });
});

describe("restore requires a new root", () => {
  it("refuses a destination that already holds a Memory repository but no database", async () => {
    // `docs/storage.md` §Storage Extension and backup: restore extracts "into a new
    // private root, refuses an active destination". A root holding a Memory
    // repository is active even without a database beside it: restoring over it
    // would merge two histories.
    const directory = await root();
    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const objects = new ContentObjectStore(join(directory, "objects"));
    const service = new BackupService(join(directory, "data"), objects, async () => true);
    const sources: BackupSources = {
      snapshotDatabase: async (snapshotPath) => {
        await writeFile(snapshotPath, "");
      },
      nativeSessionFiles: async () => [],
      memoryCommitFiles: async () => [],
    };
    const exported = await service.export({ destination: "local", objects: [], policyMetadata: {}, sources });

    const occupied = join(directory, "occupied");
    await mkdir(join(occupied, "memory"), { recursive: true });

    await expect(service.restore(exported.bundlePath, occupied)).rejects.toThrow(/not a new root/);
  });
});

describe("restore rejects links", () => {
  it("refuses a bundle member that resolves through a symbolic link", async () => {
    // `docs/storage.md` §Storage Extension and backup: "Absolute paths, traversal
    // and links are rejected." A lexical check cannot see a link: the member path
    // stays inside the bundle while the read escapes through it.
    const directory = await root();
    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const objects = new ContentObjectStore(join(directory, "objects"));
    const service = new BackupService(join(directory, "data"), objects, async () => true);

    const sessions = join(directory, "sessions");
    await mkdir(sessions, { recursive: true });
    const sessionFile = join(sessions, "0.jsonl");
    await writeFile(sessionFile, "{}\n");
    const sources: BackupSources = {
      snapshotDatabase: async (snapshotPath) => {
        await writeFile(snapshotPath, "");
      },
      nativeSessionFiles: async () => [sessionFile],
      memoryCommitFiles: async () => [],
    };
    const exported = await service.export({ destination: "local", objects: [], policyMetadata: {}, sources });

    // A member inside the bundle that is a link to a file outside it.
    const outside = join(directory, "outside.jsonl");
    await writeFile(outside, "secret\n");
    const memberPath = join(exported.bundlePath, "sessions", "0.jsonl");
    await rm(memberPath);
    await symlink(outside, memberPath);

    await expect(service.restore(exported.bundlePath, join(directory, "restored"))).rejects.toThrow(/link/i);
  });
});

describe("restore imports only the Memory repository's own refs", () => {
  it("does not let a bundle introduce a ref the host never published", async () => {
    // A bundle is read-only export data. Importing `refs/*` would let it write any
    // ref it names — including the published ref a Memory read resolves against.
    const directory = await root();
    const memoryDirectory = join(directory, "memory");
    await promisify(execFile)("git", ["init", "--bare", memoryDirectory]);
    const git = promisify(execFile);
    const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const commitResult = await git("git", [
      "-C", memoryDirectory, "-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", emptyTree, "-m", "initial",
    ]);
    const commit = commitResult.stdout.trim();
    // The refs the Memory repository actually writes.
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/ohara/memory/published", commit]);
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/ohara/memory/candidates/request-1", commit]);
    // Refs the host never writes: nothing in the Memory repository creates
    // branches, tags or notes, so a restore that imported them would carry a
    // history the host never published.
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/heads/hostile", commit]);
    await git("git", ["-C", memoryDirectory, "update-ref", "refs/notes/hostile", commit]);

    const store = await ExecutionStore.open(join(directory, "state"));
    stores.push(store);
    const objects = new ContentObjectStore(join(directory, "objects"));
    const service = new BackupService(join(directory, "data"), objects, async () => true);
    // The real source, so the bundle carries a Memory repository to import.
    const sources = new HostBackupSources({
      store,
      sessionsDirectory: join(directory, "sessions"),
      memoryDirectory,
    });
    const exported = await service.export({ destination: "local", objects: [], policyMetadata: {}, sources });
    const restored = await service.restore(exported.bundlePath, join(directory, "restored"));

    // The published ref and the pinned candidate arrive; nothing else does.
    const refs = await git("git", ["-C", join(restored, "memory"), "for-each-ref", "--format=%(refname)"]);
    const names = refs.stdout.split("\n").filter((line) => line.length > 0);
    expect(names).toEqual(
      expect.arrayContaining(["refs/ohara/memory/published", "refs/ohara/memory/candidates/request-1"]),
    );
    expect(names.every((ref) => ref.startsWith("refs/ohara/memory/"))).toBe(true);
  });
});
