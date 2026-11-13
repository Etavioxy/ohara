/**
 * Moves inactive payloads into recoverable compressed archives.
 *
 * Only inactive payloads can move. Live session files and a Memory repository
 * used for writes are not archived in place. A manifest records every
 * reference, content hash, original locator and policy reference.
 *
 * Order: write and verify the complete bundle, publish locator changes, then
 * remove redundant active copies. At least one verified copy remains until
 * publication completes.
 */

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import type { ContentObjectStore } from "./content-objects.js";

export interface ArchiveRequest {
  reference: string;
  sha256: string;
  policyRef: string;
  active: boolean;
}

export interface ArchiveEntry {
  reference: string;
  sha256: string;
  policyRef: string;
  bundleLocator: string;
  state: "archived" | "publishing";
}

export interface BundleMember {
  name: string;
  content: Buffer;
  type?: "file" | "symlink";
  linkTarget?: string;
}

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

interface Manifest {
  entries: ArchiveEntry[];
}

export class ArchiveService {
  readonly #root: string;
  readonly #objects: ContentObjectStore;
  readonly #entries = new Map<string, ArchiveEntry>();

  constructor(root: string, objects: ContentObjectStore) {
    this.#root = root;
    this.#objects = objects;
  }

  #archivesDirectory(): string {
    return join(this.#root, "archives");
  }

  #manifestPath(): string {
    return join(this.#archivesDirectory(), "manifest.json");
  }

  bundlePathOf(reference: string): string {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    return join(this.#root, entry.bundleLocator);
  }

  policyOf(reference: string): string | undefined {
    return this.#entries.get(reference)?.policyRef;
  }

  /**
   * Archives one inactive payload.
   *
   * The bundle is written and verified before the locator is published, so an
   * interrupted move leaves the original copy intact.
   */
  async archive(request: ArchiveRequest): Promise<ArchiveEntry> {
    if (request.active) {
      throw new ArchiveError(`only inactive payloads can be archived: ${request.reference}`);
    }
    const content = await this.#objects.read(request.sha256);
    const digest = createHash("sha256").update(content).digest("hex");
    if (digest !== request.sha256) {
      throw new ArchiveError(`content hash mismatch for ${request.reference}`);
    }

    await mkdir(this.#archivesDirectory(), { recursive: true, mode: 0o700 });
    const bundleLocator = join("archives", `${request.sha256}.tar.gz`);
    const bundlePath = join(this.#root, bundleLocator);
    await this.writeBundleForTest(bundlePath, [{ name: request.sha256, content }]);

    // The locator is published only after the bundle exists, and the entry stays
    // "publishing" until the bundle has been read back and verified.
    const entry: ArchiveEntry = {
      reference: request.reference,
      sha256: request.sha256,
      policyRef: request.policyRef,
      bundleLocator,
      state: "publishing",
    };
    this.#entries.set(request.reference, entry);
    await this.#persistManifest();

    const verified = await this.readBundle(bundlePath);
    const member = verified.find((candidate) => candidate.name === request.sha256);
    if (member === undefined) {
      throw new ArchiveError(`archive bundle is missing its member for ${request.reference}`);
    }
    const memberDigest = createHash("sha256").update(member.content).digest("hex");
    if (memberDigest !== request.sha256) {
      throw new ArchiveError(`archive member hash mismatch for ${request.reference}`);
    }

    entry.state = "archived";
    await this.#persistManifest();
    return entry;
  }

  /** Resolves an archived reference, verifying the member hash before returning it. */
  async resolve(reference: string): Promise<Buffer> {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    const bundlePath = join(this.#root, entry.bundleLocator);
    let members: BundleMember[];
    try {
      members = await this.readBundle(bundlePath);
    } catch {
      throw new ArchiveError(`archive bundle failed verification for ${reference}`);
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

  /** Recovers locator publication for entries interrupted mid-move. */
  async recover(): Promise<string[]> {
    // A restarted host has no in-memory entries; a live one keeps its own state.
    if (this.#entries.size === 0) {
      await this.#loadManifest();
    }
    const recovered: string[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.state !== "publishing") continue;
      const bundlePath = join(this.#root, entry.bundleLocator);
      try {
        await stat(bundlePath);
        entry.state = "archived";
        recovered.push(entry.reference);
      } catch {
        // The bundle never completed; the original copy is still authoritative.
      }
    }
    await this.#persistManifest();
    return recovered;
  }

  /** Test hook: marks an entry as interrupted between bundle write and publication. */
  simulateInterruptedPublication(reference: string): void {
    const entry = this.#entries.get(reference);
    if (entry === undefined) {
      throw new ArchiveError(`reference is not archived: ${reference}`);
    }
    entry.state = "publishing";
    void this.#persistManifest();
  }

  /** Writes a gzip-compressed tar bundle from explicit members. */
  async writeBundleForTest(bundlePath: string, members: readonly BundleMember[]): Promise<void> {
    await mkdir(dirname(bundlePath), { recursive: true, mode: 0o700 });
    const tar = buildTar(members);
    const temporary = `.tmp`;
    await pipeline(Readable.from(tar), createGzip(), createWriteStream(temporary, { mode: 0o600 }));
    await rename(temporary, bundlePath);
  }

  /**
   * Restores a bundle into a private staging directory.
   *
   * Absolute paths, traversal and links are rejected before anything is
   * written.
   */
  async restoreBundle(bundlePath: string, destination: string): Promise<string> {
    const members = await this.readBundle(bundlePath);
    for (const member of members) {
      if (member.type === "symlink") {
        throw new ArchiveError(`archive member is a link: ${member.name}`);
      }
      if (isAbsolute(member.name)) {
        throw new ArchiveError(`archive member has an absolute path: ${member.name}`);
      }
      const normalized = normalize(member.name);
      if (normalized.startsWith("..") || normalized.includes(`..${sep}`)) {
        throw new ArchiveError(`archive member has a traversal path: ${member.name}`);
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

  async readBundle(bundlePath: string): Promise<BundleMember[]> {
    const compressed = await readFile(bundlePath);
    const raw = await new Promise<Buffer>((resolve, reject) => {
      const gunzip = createGunzip();
      const chunks: Buffer[] = [];
      gunzip.on("data", (chunk: Buffer) => chunks.push(chunk));
      gunzip.on("end", () => resolve(Buffer.concat(chunks)));
      gunzip.on("error", reject);
      gunzip.end(compressed);
    });
    return parseTar(raw);
  }

  async #persistManifest(): Promise<void> {
    await mkdir(this.#archivesDirectory(), { recursive: true, mode: 0o700 });
    const manifest: Manifest = { entries: [...this.#entries.values()] };
    await writeFile(this.#manifestPath(), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  }

  async #loadManifest(): Promise<void> {
    try {
      const raw = await readFile(this.#manifestPath(), "utf8");
      const manifest = JSON.parse(raw) as Manifest;
      this.#entries.clear();
      for (const entry of manifest.entries) this.#entries.set(entry.reference, entry);
    } catch {
      // No manifest yet.
    }
  }

  /** Removes the redundant active copy after publication. */
  async removeActiveCopy(sha256: string): Promise<void> {
    await rm(join(this.#root, "objects", sha256.slice(0, 2), sha256), { force: true });
  }
}

const BLOCK = 512;

function pad(value: number): number {
  return Math.ceil(value / BLOCK) * BLOCK;
}

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  target.write(text, offset, length - 1, "ascii");
  target.write("\0", offset + length - 1, 1, "ascii");
}

/** Builds a minimal ustar archive from explicit members. */
export function buildTar(members: readonly BundleMember[]): Buffer {
  const blocks: Buffer[] = [];
  for (const member of members) {
    const header = Buffer.alloc(BLOCK, 0);
    header.write(member.name, 0, 100, "utf8");
    writeOctal(header, 100, 8, member.type === "symlink" ? 0o777 : 0o600);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, member.type === "symlink" ? 0 : member.content.byteLength);
    writeOctal(header, 136, 12, 0);
    header.write("        ", 148, 8, "ascii");
    header.write(member.type === "symlink" ? "2" : "0", 156, 1, "ascii");
    if (member.type === "symlink" && member.linkTarget !== undefined) {
      header.write(member.linkTarget, 157, 100, "utf8");
    }
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");

    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header.write("\0 ", 154, 2, "ascii");

    blocks.push(header);
    if (member.type !== "symlink") {
      blocks.push(member.content);
      const remainder = member.content.byteLength % BLOCK;
      if (remainder !== 0) blocks.push(Buffer.alloc(BLOCK - remainder, 0));
    }
  }
  blocks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(blocks);
}

export function parseTar(raw: Buffer): BundleMember[] {
  const members: BundleMember[] = [];
  let offset = 0;
  while (offset + BLOCK <= raw.byteLength) {
    const header = raw.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;

    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const size = parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim() || "0", 8);
    const typeFlag = header.subarray(156, 157).toString("ascii");
    const linkTarget = header.subarray(157, 257).toString("utf8").replace(/\0.*$/, "");
    offset += BLOCK;

    if (typeFlag === "2") {
      members.push({ name, content: Buffer.alloc(0), type: "symlink", linkTarget });
      continue;
    }
    const content = raw.subarray(offset, offset + size);
    members.push({ name, content: Buffer.from(content), type: "file" });
    offset += pad(size);
  }
  return members;
}
