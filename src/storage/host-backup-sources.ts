/**
 * The host surfaces a backup needs.
 *
 * A backup is a read-only export: it reads the database, the native session files
 * and the Memory commits, and writes nothing back. Each source is read at the
 * moment the export runs, so the bundle describes one consistent cut rather than
 * a mixture of moments.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExecutionStore } from "./execution-store.js";
import type { BackupSources } from "./backup.js";

export interface HostBackupSourcesOptions {
  store: ExecutionStore;
  /** Where native session files live. */
  sessionsDirectory: string;
  /** Where the Memory repository lives, when one is configured. */
  memoryDirectory?: string;
}

export class HostBackupSources implements BackupSources {
  readonly #options: HostBackupSourcesOptions;
  /** Staging directories this source created, removed by `release`. */
  readonly #staging: string[] = [];

  constructor(options: HostBackupSourcesOptions) {
    this.#options = options;
  }

  /**
   * Writes a consistent SQLite snapshot.
   *
   * `VACUUM INTO` produces a single file that is consistent without stopping the
   * writer, which is what a read-only export needs.
   */
  async snapshotDatabase(destination: string): Promise<void> {
    this.#options.store.run(`vacuum into ?`, destination);
  }

  /** The native session files, as absolute paths. */
  async nativeSessionFiles(): Promise<string[]> {
    try {
      const entries = await readdir(this.#options.sessionsDirectory);
      return entries
        .filter((entry) => entry.endsWith(".jsonl"))
        .map((entry) => join(this.#options.sessionsDirectory, entry));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  /**
   * The reachable Memory commits.
   *
   * A host without a Memory repository has none; an empty list is the honest
   * answer rather than a failure, because the backup still describes everything
   * the host does hold.
   */
  async memoryCommitFiles(): Promise<string[]> {
    const directory = this.#options.memoryDirectory;
    if (directory === undefined) return [];
    // `docs/storage.md` §Storage Extension and backup: the bundle copies
    // "reachable Memory commits". The Memory repository is a bare Git repository,
    // so its documents are blobs rather than files beside the database — listing
    // `*.md` produced nothing and a restore could not rebuild Memory at all. A
    // bundle carries every reachable commit in one file the manifest can name.
    const entries = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (entries === undefined) return [];
    const staging = await mkdtemp(join(tmpdir(), "ohara-memory-bundle-"));
    // The directory is registered before the git call so a failure and a later
    // `release` both reach it: a staging directory nobody removes is a leak that
    // grows with every export.
    this.#staging.push(staging);
    const bundle = join(staging, "memory.bundle");
    try {
      // `--all` includes every ref, so a candidate pinned by an interrupted write
      // and a published revision both survive the round trip.
      await promisify(execFile)("git", ["-C", directory, "bundle", "create", bundle, "--all"], { timeout: 30_000 });
    } catch (error) {
      await this.release();
      throw error;
    }
    // The staged file outlives this call because the caller copies it into the
    // bundle; `release` removes it once that copy is done.
    return [bundle];
  }

  /**
   * Removes every staging directory this source created.
   *
   * `memoryCommitFiles` has to hand the caller a file path, so the file cannot be
   * removed inside that call. The owner of the export calls this once the bundle
   * is written, which is what keeps a staging directory from outliving its use.
   */
  async release(): Promise<void> {
    for (const staging of this.#staging.splice(0)) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}
