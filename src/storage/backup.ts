/**
 * Exports and restores consistent backup bundles.
 *
 * A backup is a read-only export, never another active writer. The host stops
 * accepting new mutations and waits for Pi to settle at native entry boundaries;
 * if a consistent cut cannot be reached, export fails explicitly rather than
 * publishing a partial backup.
 *
 * The bundle carries a SQLite snapshot taken through the backup API, the
 * immutable objects, the native session files and the reachable Memory commits,
 * so a restore reproduces the records rather than only their hashes.
 *
 * Remote failure marks that export failed without blocking execution or
 * deleting the local bundle.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { ContentObjectStore } from "./content-objects.js";

export interface BackupObject {
  sha256: string;
  locator: string;
}

export interface RemoteExport {
  command: string;
  args: string[];
  /** Exports `bundlePath`; a non-zero exit is a failed export. */
  run(bundlePath: string): Promise<number>;
}

/** The host surfaces a backup needs; each one is read-only during export. */
export interface BackupSources {
  /** Writes a consistent SQLite snapshot to `destination`. */
  snapshotDatabase(destination: string): Promise<void>;
  /** Native session files, as absolute paths. */
  nativeSessionFiles(): Promise<string[]>;
  /** Reachable Memory commits, as absolute paths under the Memory repository. */
  memoryCommitFiles(): Promise<string[]>;
  /**
   * Removes whatever staging the source created for this export.
   *
   * A source hands the export files it had to materialize, so it owns their
   * lifetime: without a release step a staging directory outlives the export that
   * used it, and the leak grows with every backup.
   */
  release?(): Promise<void>;
}

export interface BackupRequest {
  destination: "local" | "remote";
  /**
   * Where the bundle is written.
   *
   * A caller that names a directory gets the bundle there; without one the bundle
   * lands under the host's own root. The bundle is assembled in a staging
   * directory beside its final path and renamed into place, so a partial export
   * is never published.
   */
  outputDirectory?: string;
  objects: BackupObject[];
  policyMetadata: Record<string, string>;
  sources: BackupSources;
  remote?: RemoteExport;
}

export interface BackupManifest {
  databaseCut: number;
  objects: BackupObject[];
  policyMetadata: Record<string, string>;
  nativeSessions: string[];
  memoryCommits: string[];
  excluded: string[];
  createdAt: string;
}

/**
 * Resolves a manifest member name inside a root, refusing anything that escapes it.
 *
 * `docs/storage.md` §Storage Extension and backup: "Absolute paths, traversal and
 * links are rejected." The name comes from the bundle's own manifest, so it is
 * untrusted: a `../` segment or an absolute path would write outside the
 * destination the user chose.
 */
function containedPath(root: string, name: string): string {
  const resolvedRoot = resolve(root);
  const candidate = resolve(resolvedRoot, name);
  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${sep}`)) {
    throw new BackupError(`a bundle member escapes its root: ${name}`);
  }
  // The root itself is not a member.
  if (candidate === resolvedRoot) throw new BackupError(`a bundle member names its root: ${name}`);
  return candidate;
}

/**
 * Resolves a bundle member and refuses it when any part of the path is a link.
 *
 * §Storage Extension and backup rejects "absolute paths, traversal and links".
 * A lexical containment check cannot see a link: the name stays inside the root
 * while the read leaves through it, so each component is inspected.
 */
async function linkedMemberPath(root: string, name: string): Promise<string> {
  const contained = containedPath(root, name);
  const relative = contained.slice(resolve(root).length).split(sep).filter((part) => part.length > 0);
  let walked = resolve(root);
  for (const part of relative) {
    walked = join(walked, part);
    const stats = await lstat(walked).catch(() => undefined);
    if (stats?.isSymbolicLink() === true) {
      throw new BackupError(`a bundle member resolves through a link: ${name}`);
    }
  }
  return contained;
}

export interface ExportedBackup {
  bundlePath: string;
  manifest: BackupManifest;
  state: "exported" | "remote_failed";
}

export class BackupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message);
    this.name = "BackupError";
  }
}

/**
 * What a bundle never carries, in the four names the manifest publishes.
 *
 * Two are data-root directories and two are kinds, and the manifest's reader needs no more than what
 * `docs/storage.md` §Storage Extension and backup states: "Runtime locks, browser sessions and
 * provider credentials are not restored as live authority; credentials are reprovisioned and client
 * cursors reset under the new host", with `toolset/` added there by §Layout and ownership — "a bundle
 * migrates between machines, and an executable filing describes only the machine it was written on".
 *
 * `runtime` holds this host's lease and cursor records; `browser_sessions` and `provider_credentials`
 * are the two things a restore must not treat as live authority, and neither is a directory under the
 * data root, which is why this list does not read as a listing of `data/`.
 */
const EXCLUDED_FROM_BUNDLE = ["runtime", "browser_sessions", "provider_credentials", "toolset"];

export class BackupService {
  readonly #root: string;
  readonly #objects: ContentObjectStore;
  readonly #quiesce: () => Promise<boolean>;

  constructor(root: string, objects: ContentObjectStore, quiesce: () => Promise<boolean>) {
    this.#root = root;
    this.#objects = objects;
    this.#quiesce = quiesce;
  }

  /**
   * Exports one consistent bundle.
   *
   * The host is asked to reach a consistent cut first; a refusal fails the
   * export rather than publishing a partial bundle. The bundle is assembled in a
   * staging directory and renamed into place.
   */
  async export(request: BackupRequest): Promise<ExportedBackup> {
    const settled = await this.#quiesce();
    if (!settled) {
      throw new BackupError("a consistent cut could not be reached; no partial backup is published");
    }

    const bundlePath = join(
      request.outputDirectory ?? join(this.#root, "backups"),
      `backup-${Date.now()}`,
    );
    const stagingPath = `${bundlePath}.staging`;
    await mkdir(join(stagingPath, "objects"), { recursive: true, mode: 0o700 });
    await mkdir(join(stagingPath, "sessions"), { recursive: true, mode: 0o700 });
    await mkdir(join(stagingPath, "memory"), { recursive: true, mode: 0o700 });

    try {
      for (const object of request.objects) {
        const content = await this.#objects.read(object.sha256);
        const digest = createHash("sha256").update(content).digest("hex");
        if (digest !== object.sha256) {
          throw new BackupError(`object hash mismatch during export: ${object.sha256}`);
        }
        await writeFile(join(stagingPath, "objects", object.sha256), content, { mode: 0o600 });
      }

      await request.sources.snapshotDatabase(join(stagingPath, "state.sqlite"));

      const nativeSessions: string[] = [];
      for (const [index, file] of (await request.sources.nativeSessionFiles()).entries()) {
        const name = `sessions/${index}.jsonl`;
        await copyFile(file, join(stagingPath, name));
        nativeSessions.push(name);
      }

      const memoryCommits: string[] = [];
      const memoryFiles = await request.sources.memoryCommitFiles();
      for (const [index, file] of memoryFiles.entries()) {
        // The member keeps the source's own extension: restore tells a Git bundle
        // from a plain document by it, and a numbered name would lose that.
        const name = `memory/${index}${extname(file)}`;
        await copyFile(file, join(stagingPath, name));
        memoryCommits.push(name);
      }

      const manifest: BackupManifest = {
        databaseCut: await this.#databaseCut(stagingPath),
        objects: request.objects,
        policyMetadata: request.policyMetadata,
        nativeSessions,
        memoryCommits,
        excluded: [...EXCLUDED_FROM_BUNDLE],
        createdAt: new Date().toISOString(),
      };
      await writeFile(join(stagingPath, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
      await rename(stagingPath, bundlePath);
      // The source's own staging is only needed until its files are copied into the
      // bundle; releasing it here is what keeps an export from leaving one temp
      // directory behind per run.
      await request.sources.release?.();

      if (request.destination === "remote") {
        if (request.remote === undefined) {
          throw new BackupError("a remote export needs an exporter command");
        }
        const exitCode = await request.remote.run(bundlePath);
        return { bundlePath, manifest, state: exitCode === 0 ? "exported" : "remote_failed" };
      }

      return { bundlePath, manifest, state: "exported" };
    } catch (error) {
      // A source's staging is its own resource, so a failed export must release it
      // too: the success path is not the only one that created it.
      await request.sources.release?.();
      await rm(stagingPath, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Restores a bundle into a new private root after verifying every hash.
   *
   * An active destination is refused; restored work is not activated
   * automatically.
   */
  async restore(bundlePath: string, destination: string): Promise<string> {
    const manifest = JSON.parse(await readFile(join(bundlePath, "manifest.json"), "utf8")) as BackupManifest;

    // An active destination is this host's own root or a root that already holds
    // a database; restoring over either would merge histories. A destination
    // that cannot be inspected is an error, not an absent database.
    // `docs/storage.md` §Storage Extension and backup: restore verifies hashes
    // "into a new private root, refuses an active destination". A root holding a
    // database is active, and so is one holding anything else — a Memory
    // repository without a database is still a root whose histories would be
    // merged. "New" means nothing is there yet.
    const existing = await readdir(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw new BackupError(`the restore destination cannot be inspected: ${destination}`, { cause: error });
    });
    if (resolve(destination) === resolve(this.#root)) {
      throw new BackupError(`destination is an active data root: ${destination}`);
    }
    if (existing !== undefined && existing.length > 0) {
      throw new BackupError(`destination is not a new root: ${destination}`);
    }

    await mkdir(join(destination, "objects"), { recursive: true, mode: 0o700 });
    for (const object of manifest.objects) {
      // The hash is a manifest field, so it is untrusted like any member name —
      // and a bundle could hold `objects/<sha>` as a link out of itself, which a
      // lexical containment check cannot see.
      const content = await readFile(await linkedMemberPath(join(bundlePath, "objects"), object.sha256));
      const digest = createHash("sha256").update(content).digest("hex");
      if (digest !== object.sha256) {
        throw new BackupError(`restored object hash mismatch: ${object.sha256}`);
      }
      await writeFile(join(destination, "objects", object.sha256), content, { mode: 0o600 });
    }

    await mkdir(join(destination, "sessions"), { recursive: true, mode: 0o700 });
    for (const name of manifest.nativeSessions) {
      // `docs/storage.md` §Storage Extension and backup: "Absolute paths,
      // traversal and links are rejected." A manifest is data from the bundle, so
      // a member name is untrusted until it is shown to stay inside the bundle and
      // the destination.
      // The member name is relative to the bundle root, not to its own directory,
      // so it repeats the `sessions/` segment the destination already supplies.
      const source = await linkedMemberPath(bundlePath, name);
      const target = containedPath(destination, name);
      await copyFile(source, target);
    }

    // `docs/storage.md` §Storage Extension and backup: restore "verifies all
    // hashes into a new private root". A Memory member is a Git bundle, so
    // restoring it means rebuilding the repository rather than leaving an opaque
    // file where a repository is expected: a bundle that stayed a file would make
    // Memory unreadable after a restore.
    const memoryDirectory = join(destination, "memory");
    for (const name of manifest.memoryCommits) {
      const from = await linkedMemberPath(bundlePath, name);
      if (name.endsWith(".bundle")) {
        await mkdir(memoryDirectory, { recursive: true, mode: 0o700 });
        await promisify(execFile)("git", ["init", "--bare", memoryDirectory], { timeout: 30_000 });
        // `unbundle` only reports what a bundle holds; fetching it is what writes
        // the refs, so the restored repository actually has the commits.
        // Only the refs the Memory repository itself writes are imported —
        // `refs/ohara/memory/published` and the pinned candidates. A bundle is
        // read-only export data, so importing anything else would let it name a
        // history the host never published, and `docs/memory.md` §Transactional
        // writes has Git alone decide which revision readers see through that
        // private ref.
        await promisify(execFile)(
          "git",
          ["-C", memoryDirectory, "fetch", resolve(from), "+refs/ohara/memory/*:refs/ohara/memory/*"],
          { timeout: 60_000 },
        );
        continue;
      }
      await mkdir(memoryDirectory, { recursive: true, mode: 0o700 });
      await copyFile(from, containedPath(memoryDirectory, name.split("/").at(-1)!));
    }

    await copyFile(join(bundlePath, "state.sqlite"), join(destination, "state.sqlite"));
    await writeFile(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return destination;
  }

  /** Removes a published bundle; used when an operator discards an export. */
  async discard(bundlePath: string): Promise<void> {
    await rm(bundlePath, { recursive: true, force: true });
  }

  /** The database cut is the snapshot's own page count, not a caller's integer. */
  async #databaseCut(stagingPath: string): Promise<number> {
    const snapshot = await stat(join(stagingPath, "state.sqlite"));
    return snapshot.size;
  }
}
