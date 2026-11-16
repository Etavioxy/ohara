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

/**
 * The locator of a payload in the content-object store.
 *
 * The store shards by the first two hex characters of the digest, so the locator
 * is that relative path. It is not the digest itself: the digest is the
 * identity, and the same identity can move into an archive bundle, at which
 * point the locator changes while the identity does not.
 */
export function contentLocatorOf(sha256: string): string {
  return `objects/${sha256.slice(0, 2)}/${sha256}`;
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
   * Reads a payload at a recorded locator.
   *
   * A locator that still names the content-object path resolves there; one that
   * names an archive member is resolved by the archive service, which is why the
   * digest is passed alongside: it is the identity the locator is expected to
   * still describe.
   */
  /**
   * Reads a payload at a recorded locator.
   *
   * A locator that still names the content-object path resolves there. A locator
   * that names an archive bundle is not resolvable here: the archive service owns
   * bundle reads and applies its own authorization, so this reports that the
   * payload has moved rather than reading around that check.
   */
  async readAt(locator: string, sha256: string): Promise<Buffer> {
    if (locator === contentLocatorOf(sha256)) {
      return this.read(sha256);
    }
    throw new Error(`the payload has moved into an archive and is read through the archive service: ${locator}`);
  }

  /**
   * Every object currently stored, by digest.
   *
   * A backup copies "immutable objects, native sessions and reachable Memory commits"
   * (`docs/storage.md`), and a caller cannot list them itself: the two-level layout is this
   * store's own arrangement, so the enumeration belongs beside the layout rather than to
   * each caller that wants a complete bundle. The previous caller passed `objects: []`,
   * which produced a manifest that claimed a complete backup and carried no payloads.
   *
   * An unreadable store is reported rather than treated as empty: a backup that silently
   * omits everything is worse than one that refuses.
   */
  async list(): Promise<{ sha256: string; locator: string }[]> {
    const objects: { sha256: string; locator: string }[] = [];
    let prefixes: string[];
    try {
      prefixes = await readdir(this.#root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return objects;
      throw new Error(`the object store cannot be read: ${this.#root}`, { cause: error });
    }
    for (const prefix of prefixes.sort()) {
      if (prefix.startsWith(".")) continue;
      const directory = join(this.#root, prefix);
      let entries: string[];
      try {
        entries = await readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new Error(`an object prefix cannot be read: ${directory}`, { cause: error });
      }
      for (const entry of entries.sort()) {
        // A temporary file is a write in progress, not an object: it is not reachable by
        // digest and copying one would publish a half-written payload.
        if (entry.startsWith(".tmp-")) continue;
        objects.push({ sha256: entry, locator: contentLocatorOf(entry) });
      }
    }
    return objects;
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
