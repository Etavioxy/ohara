/**
 * Moves inactive payloads into recoverable compressed archives.
 *
 * Only inactive payloads can move. The service decides activity itself from the
 * reference kind and the caller's activity report, rather than trusting a single
 * boolean: a live session file and a Memory repository used for writes are never
 * archived in place.
 *
 * A manifest records every reference, content hash, original locator and policy
 * reference. Restore checks authorization and the manifest before materializing
 * anything, and extracts only declared regular-file members.
 *
 * Order: write and verify the complete bundle, publish locator changes, then
 * remove redundant active copies. At least one verified copy remains until
 * publication completes.
 */

import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import type { ContentObjectStore } from "./content-objects.js";
import { parseReference, type RecordKind } from "./reference.js";
import { buildTar, parseTar, TarError, type BundleMember } from "./tar.js";

export type { BundleMember } from "./tar.js";

/** Kinds that may never be archived in place, whatever the caller reports. */
const NEVER_ARCHIVED: ReadonlySet<RecordKind> = new Set(["session_entry", "memory_revision"]);

export interface ArchiveRequest {
  reference: string;
  sha256: string;
  /** The caller's report; the service still refuses kinds that are never inactive. */
  active: boolean;
  /** The locator the reference resolves to before the move. */
  originalLocator: string;
}

export interface ArchiveEntry {
  reference: string;
  sha256: string;
  policyRef: string;
  originalLocator: string;
  bundleLocator: string;
  state: "archived" | "publishing";
}

export interface ArchiveServiceOptions {
  root: string;
  objects: ContentObjectStore;
  /** Authorizes a read of an archived reference; denial and absence look alike. */
  authorize(reference: string, policyRef: string): boolean;
  /**
   * Resolves the policy that governs a reference.
   *
   * The policy comes from the record itself, not from the caller: accepting it as
   * an argument would let a caller archive restricted content under a looser
   * policy and keep reading it after the move.
   */
  policyOfRecord(reference: string): string | undefined;
  /** Publishes the locator change in the owning store. */
  publishLocator?(reference: string, bundleLocator: string): void;
}

export class ArchiveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ArchiveError";
  }
}

interface Manifest {
  entries: ArchiveEntry[];
}

export class ArchiveService {
  readonly #options: ArchiveServiceOptions;
  readonly #entries = new Map<string, ArchiveEntry>();

  constructor(options: ArchiveServiceOptions) {
    this.#options = options;
  }

  #root(): string {
    return this.#options.root;
  }

  #archivesDirectory(): string {
    return join(this.#root(), "archives");
  }

  #manifestPath(): string {
    return join(this.#archivesDirectory(), "manifest.json");
  }

  /**
   * The bundle path of an archived reference.
   *
   * Authorization runs here as well as in `resolve`, because a caller that can
   * obtain the path could otherwise read the bundle directly and skip the check.
   */
  bundlePathOf(reference: string): string {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    if (!this.#options.authorize(reference, entry.policyRef)) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    return join(this.#root(), entry.bundleLocator);
  }

  policyOf(reference: string): string | undefined {
    return this.#entries.get(reference)?.policyRef;
  }

  originalLocatorOf(reference: string): string | undefined {
    return this.#entries.get(reference)?.originalLocator;
  }

  /**
   * Archives one inactive payload.
   *
   * The bundle is written and verified before the locator is published, so an
   * interrupted move leaves the original copy intact.
   */
  async archive(request: ArchiveRequest): Promise<ArchiveEntry> {
    const kind = parseReference(request.reference).kind;
    if (NEVER_ARCHIVED.has(kind)) {
      throw new ArchiveError(`a ${kind} is never archived in place: ${request.reference}`);
    }
    if (request.active) {
      throw new ArchiveError(`only inactive payloads can be archived: ${request.reference}`);
    }

    // Archiving removes the active copy when it finishes, and that removal is itself a
    // write to the record. Asking here means a caller who may not archive is refused
    // before anything moves: the check used to sit at the removal, so a refusal arrived
    // after the bundle was written and the locator published — the manifest said
    // `archived` while the command reported failure and the active copy stayed.
    const policyRef = this.#options.policyOfRecord(request.reference);
    if (policyRef === undefined) {
      throw new ArchiveError(`the reference has no resolvable policy: ${request.reference}`);
    }
    if (!this.#options.authorize(request.reference, policyRef)) {
      throw new ArchiveError(`reference is not archived: ${request.reference}`);
    }
    if (policyRef === undefined) {
      throw new ArchiveError(`the reference has no resolvable policy: ${request.reference}`);
    }

    const content = await this.#options.objects.read(request.sha256);
    const digest = createHash("sha256").update(content).digest("hex");
    if (digest !== request.sha256) {
      throw new ArchiveError(`content hash mismatch for ${request.reference}`);
    }

    await mkdir(this.#archivesDirectory(), { recursive: true, mode: 0o700 });
    const bundleLocator = join("archives", `${request.sha256}.tar.gz`);
    const bundlePath = join(this.#root(), bundleLocator);
    await this.writeBundle(bundlePath, [{ name: request.sha256, content }]);

    // The locator is published only after the bundle exists, and the entry stays
    // "publishing" until the bundle has been read back and verified.
    const entry: ArchiveEntry = {
      reference: request.reference,
      sha256: request.sha256,
      policyRef,
      originalLocator: request.originalLocator,
      bundleLocator,
      state: "publishing",
    };
    this.#entries.set(request.reference, entry);
    await this.#persistManifest();

    const verified = await this.#readBundle(bundlePath);
    const member = verified.find((candidate) => candidate.name === request.sha256);
    if (member === undefined) {
      throw new ArchiveError(`archive bundle is missing its member for ${request.reference}`);
    }
    const memberDigest = createHash("sha256").update(member.content).digest("hex");
    if (memberDigest !== request.sha256) {
      throw new ArchiveError(`archive member hash mismatch for ${request.reference}`);
    }

    this.#options.publishLocator?.(request.reference, bundleLocator);
    entry.state = "archived";
    await this.#persistManifest();

    // The move completes here: the bundle is verified and the locator is
    // published, so the active copy is now redundant. Removing it is what makes
    // this a move rather than a second copy; a failure to publish above leaves
    // the active copy in place.
    await this.removeActiveCopy(request.reference);
    return entry;
  }

  /**
   * Resolves an archived reference.
   *
   * Authorization is checked before the bundle is read, and denial is reported
   * the same way as an absent reference.
   */
  async resolve(reference: string): Promise<Buffer> {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    if (!this.#options.authorize(reference, entry.policyRef)) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }

    const bundlePath = join(this.#root(), entry.bundleLocator);
    let members: BundleMember[];
    try {
      members = await this.#readBundle(bundlePath);
    } catch (error) {
      throw new ArchiveError(`archive bundle failed verification for ${reference}`, { cause: error });
    }
    const member = members.find((candidate) => candidate.name === entry.sha256);
    if (member === undefined) {
      throw new ArchiveError(`archive member is missing for ${reference}`);
    }
    const digest = createHash("sha256").update(member.content).digest("hex");
    if (digest !== entry.sha256) {
      throw new ArchiveError(`archive member hash mismatch for ${reference}`);
    }
    return member.content;
  }

  /**
   * Recovers locator publication for entries interrupted mid-move.
   *
   * An entry is promoted only after its bundle reads back and its member hash
   * verifies; a bundle that exists but fails verification stays unpublished.
   */
  async recover(): Promise<string[]> {
    // A restarted host has no in-memory entries; a live one keeps its own state.
    if (this.#entries.size === 0) {
      await this.#loadManifest();
    }
    const recovered: string[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.state !== "publishing") continue;
      try {
        const members = await this.#readBundle(join(this.#root(), entry.bundleLocator));
        const member = members.find((candidate) => candidate.name === entry.sha256);
        if (member === undefined) continue;
        const digest = createHash("sha256").update(member.content).digest("hex");
        if (digest !== entry.sha256) continue;
        this.#options.publishLocator?.(entry.reference, entry.bundleLocator);
        entry.state = "archived";
        recovered.push(entry.reference);
      } catch {
        // The bundle never completed or does not verify; the original copy is
        // still authoritative and the entry stays unpublished.
      }
    }
    await this.#persistManifest();
    return recovered;
  }

  /** Test hook: marks an entry as interrupted between bundle write and publication. */
  async simulateInterruptedPublication(reference: string): Promise<void> {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    entry.state = "publishing";
    await this.#persistManifest();
  }

  /** Writes a gzip-compressed tar bundle atomically from explicit members. */
  async writeBundle(bundlePath: string, members: readonly BundleMember[]): Promise<void> {
    await mkdir(dirname(bundlePath), { recursive: true, mode: 0o700 });
    const tar = buildTar(members);
    const temporary = `${bundlePath}.${randomUUID()}.tmp`;
    await pipeline(Readable.from(tar), createGzip(), createWriteStream(temporary, { mode: 0o600 }));
    await rename(temporary, bundlePath);
  }

  /**
   * Restores a bundle into a private staging directory.
   *
   * Authorization and the manifest are checked before anything is written, and
   * only members the manifest declares are extracted. Absolute paths, traversal
   * and links of any kind are rejected.
   */
  async restoreBundle(bundlePath: string, destination: string): Promise<string> {
    const members = await this.#readBundle(bundlePath);
    const declared = new Set([...this.#entries.values()].map((entry) => entry.sha256));

    // Every declared member must be readable by the caller before anything is
    // written; a bundle is not a way around the policy that governs its content.
    for (const entry of this.#entries.values()) {
      if (!declared.has(entry.sha256)) continue;
      if (!this.#options.authorize(entry.reference, entry.policyRef)) {
        throw new ArchiveError(`archive member is not readable: ${entry.reference}`);
      }
    }

    for (const member of members) {
      if (member.type === "symlink" || member.type === "hardlink") {
        throw new ArchiveError(`archive member is a link: ${member.name}`);
      }
      if (isAbsolute(member.name)) {
        throw new ArchiveError(`archive member has an absolute path: ${member.name}`);
      }
      const normalized = normalize(member.name);
      if (normalized.startsWith("..") || normalized.includes(`..${sep}`)) {
        throw new ArchiveError(`archive member has a traversal path: ${member.name}`);
      }
      if (!declared.has(member.name)) {
        throw new ArchiveError(`archive member is not declared by the manifest: ${member.name}`);
      }
      const digest = createHash("sha256").update(member.content).digest("hex");
      if (digest !== member.name) {
        throw new ArchiveError(`archive member hash mismatch: ${member.name}`);
      }
    }

    await mkdir(destination, { recursive: true, mode: 0o700 });
    for (const member of members) {
      const target = join(destination, normalize(member.name));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, member.content, { mode: 0o600 });
    }
    return destination;
  }

  /** Reads a bundle for internal verification; callers outside this module use `resolve`. */
  async #readBundle(bundlePath: string): Promise<BundleMember[]> {
    const compressed = await readFile(bundlePath);
    const raw = await new Promise<Buffer>((resolve, reject) => {
      const gunzip = createGunzip();
      const chunks: Buffer[] = [];
      gunzip.on("data", (chunk: Buffer) => chunks.push(chunk));
      gunzip.on("end", () => resolve(Buffer.concat(chunks)));
      gunzip.on("error", reject);
      gunzip.end(compressed);
    });
    try {
      return parseTar(raw);
    } catch (error) {
      if (error instanceof TarError) {
        throw new ArchiveError(`the archive bundle is malformed: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }

  async #persistManifest(): Promise<void> {
    await mkdir(this.#archivesDirectory(), { recursive: true, mode: 0o700 });
    const manifest: Manifest = { entries: [...this.#entries.values()] };
    // A unique temporary name keeps concurrent publications from clobbering each
    // other; the rename is what makes the manifest swap atomic.
    const temporary = `${this.#manifestPath()}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await rename(temporary, this.#manifestPath());
  }

  /**
   * Loads the manifest.
   *
   * A missing manifest means nothing is archived yet. A manifest that exists but
   * cannot be read or parsed is an error: treating it as empty would silently
   * drop every archived reference.
   */
  async #loadManifest(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.#manifestPath(), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new ArchiveError(`the archive manifest cannot be read: ${this.#manifestPath()}`, { cause: error });
    }

    let manifest: Manifest;
    try {
      manifest = JSON.parse(raw) as Manifest;
    } catch (error) {
      throw new ArchiveError(`the archive manifest is not valid JSON: ${this.#manifestPath()}`, { cause: error });
    }
    if (!Array.isArray(manifest.entries)) {
      throw new ArchiveError(`the archive manifest has no entry list: ${this.#manifestPath()}`);
    }

    this.#entries.clear();
    for (const entry of manifest.entries) this.#entries.set(entry.reference, entry);
  }

  /**
   * Removes the redundant active copy after publication.
   *
   * Only an entry that has actually been published may lose its active copy; a
   * half-moved payload would otherwise have no verified copy left. The caller
   * must be authorized for the reference: deleting a protected record's active
   * copy is a write to it, whatever the archive already holds.
   */
  async removeActiveCopy(reference: string): Promise<void> {
    const entry = this.#entries.get(reference);
    if (entry === undefined || entry.state !== "archived") {
      throw new ArchiveError(`reference is not published to an archive: ${reference}`);
    }
    if (!this.#options.authorize(reference, entry.policyRef)) {
      // A caller who may not read it learns nothing about what the archive holds, so the
      // refusal says the reference is not published rather than that it exists and is
      // protected. That is the same answer absence gives, on purpose.
      throw new ArchiveError(`reference is not published to an archive: ${reference}`);
    }
    await rm(join(this.#root(), "objects", entry.sha256.slice(0, 2), entry.sha256), { force: true });
  }
}
