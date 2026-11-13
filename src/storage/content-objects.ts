/**
 * Stores immutable application payloads addressed by SHA-256.
 *
 * Write order is: new private temporary file, flush, atomic rename, directory
 * flush, and only then is the reference published in SQLite.
 */

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";

export interface WrittenObject {
  sha256: string;
  path: string;
  bytes: number;
  created: boolean;
}

export class ContentObjectStore {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  #pathFor(sha256: string): string {
    return join(this.#root, sha256.slice(0, 2), sha256);
  }

  async write(content: Buffer): Promise<WrittenObject> {
    const sha256 = createHash("sha256").update(content).digest("hex");
    const target = this.#pathFor(sha256);
    const directory = join(this.#root, sha256.slice(0, 2));
    await mkdir(directory, { recursive: true, mode: 0o700 });

    try {
      await readFile(target);
      return { sha256, path: target, bytes: content.byteLength, created: false };
    } catch {
      // Not yet stored; fall through to the atomic write.
    }

    const temporary = join(directory, `.tmp-${randomUUID()}`);
    const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);

    const directoryHandle = await open(directory, constants.O_RDONLY);
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }

    return { sha256, path: target, bytes: content.byteLength, created: true };
  }

  async read(sha256: string): Promise<Buffer> {
    try {
      return await readFile(this.#pathFor(sha256));
    } catch {
      throw new Error(`content object not found: ${sha256}`);
    }
  }

  /**
   * Removes objects no manifest references. Callers pass the set of hashes that
   * are still reachable; in-flight writes are excluded by the caller.
   *
   * A missing object root means there is nothing to collect. Any other read
   * failure is reported, because a collector that silently reports success on
   * an unreadable store leaves unreferenced objects in place forever.
   */
  async collect(referenced: ReadonlySet<string>): Promise<string[]> {
    const collected: string[] = [];
    let prefixes: string[];
    try {
      prefixes = await readdir(this.#root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return collected;
      throw new Error(`the object store cannot be read for collection: ${this.#root}`, { cause: error });
    }
    for (const prefix of prefixes) {
      if (prefix.startsWith(".")) continue;
      const directory = join(this.#root, prefix);
      let entries: string[];
      try {
        entries = await readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new Error(`an object prefix cannot be read for collection: ${directory}`, { cause: error });
      }
      for (const entry of entries) {
        if (entry.startsWith(".tmp-")) {
          await rm(join(directory, entry), { force: true });
          continue;
        }
        if (referenced.has(entry)) continue;
        await unlink(join(directory, entry));
        collected.push(entry);
      }
    }
    return collected;
  }
}
