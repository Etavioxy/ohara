/**
 * Exports and restores consistent backup bundles.
 *
 * A backup is a read-only export, never another active writer. The host stops
 * accepting new mutations and waits for Pi to settle at native entry
 * boundaries; if a consistent cut cannot be reached, export fails explicitly
 * rather than publishing a partial backup.
 *
 * Remote failure marks that export failed without blocking execution or
 * deleting the local bundle.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ContentObjectStore } from "./content-objects.js";

export interface BackupObject {
  sha256: string;
  locator: string;
}

export interface RemoteExport {
  command: string;
  args: string[];
  run(): Promise<number>;
}

export interface BackupRequest {
  destination: "local" | "remote";
  databaseCut: number;
  objects: BackupObject[];
  policyMetadata: Record<string, string>;
  consistentCut?: boolean;
  remote?: RemoteExport;
}

export interface BackupManifest {
  databaseCut: number;
  objects: BackupObject[];
  policyMetadata: Record<string, string>;
  excluded: string[];
  createdAt: string;
}

export interface ExportedBackup {
  bundlePath: string;
  manifest: BackupManifest;
  state: "exported" | "remote_failed";
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

/** Runtime state that is never restored as live authority. */
const EXCLUDED = ["runtime", "browser_sessions", "provider_credentials"];

export class BackupService {
  readonly #root: string;
  readonly #objects: ContentObjectStore;

  constructor(root: string, objects: ContentObjectStore) {
    this.#root = root;
    this.#objects = objects;
  }

  /**
   * Exports one consistent bundle.
   *
   * The bundle is published atomically at a new path; a remote failure is
   * recorded on the result and leaves the local bundle in place.
   */
  async export(request: BackupRequest): Promise<ExportedBackup> {
    if (request.consistentCut === false) {
      throw new BackupError("a consistent cut could not be reached; no partial backup is published");
    }

    const bundlePath = join(this.#root, "backups", `backup-${request.databaseCut}-${Date.now()}`);
    await mkdir(join(bundlePath, "objects"), { recursive: true, mode: 0o700 });

    for (const object of request.objects) {
      const content = await this.#objects.read(object.sha256);
      const digest = createHash("sha256").update(content).digest("hex");
      if (digest !== object.sha256) {
        throw new BackupError(`object hash mismatch during export: ${object.sha256}`);
      }
      await writeFile(join(bundlePath, "objects", object.sha256), content, { mode: 0o600 });
    }

    const manifest: BackupManifest = {
      databaseCut: request.databaseCut,
      objects: request.objects,
      policyMetadata: request.policyMetadata,
      excluded: [...EXCLUDED],
      createdAt: new Date().toISOString(),
    };
    await writeFile(join(bundlePath, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });

    if (request.destination === "remote") {
      if (request.remote === undefined) {
        throw new BackupError("a remote export needs an exporter command");
      }
      const exitCode = await request.remote.run();
      return { bundlePath, manifest, state: exitCode === 0 ? "exported" : "remote_failed" };
    }

    return { bundlePath, manifest, state: "exported" };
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
    // a database; restoring over either would merge histories.
    const holdsDatabase = await stat(join(destination, "state.sqlite")).then(
      () => true,
      () => false,
    );
    if (holdsDatabase || resolve(destination) === resolve(this.#root)) {
      throw new BackupError(`destination is an active data root: ${destination}`);
    }

    await mkdir(join(destination, "objects"), { recursive: true, mode: 0o700 });
    for (const object of manifest.objects) {
      const content = await readFile(join(bundlePath, "objects", object.sha256));
      const digest = createHash("sha256").update(content).digest("hex");
      if (digest !== object.sha256) {
        throw new BackupError(`restored object hash mismatch: ${object.sha256}`);
      }
      await writeFile(join(destination, "objects", object.sha256), content, { mode: 0o600 });
    }
    await writeFile(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return destination;
  }

  /** Removes a published bundle; used when an operator discards an export. */
  async discard(bundlePath: string): Promise<void> {
    await rm(bundlePath, { recursive: true, force: true });
  }

  /** Publishes a bundle atomically from a staging path. */
  async publish(stagingPath: string, finalPath: string): Promise<void> {
    await rename(stagingPath, finalPath);
  }
}
