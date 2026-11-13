/**
 * The host surfaces a backup needs.
 *
 * A backup is a read-only export: it reads the database, the native session files
 * and the Memory commits, and writes nothing back. Each source is read at the
 * moment the export runs, so the bundle describes one consistent cut rather than
 * a mixture of moments.
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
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
    try {
      const entries = await readdir(directory);
      return entries.filter((entry) => entry.endsWith(".md")).map((entry) => join(directory, entry));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}
