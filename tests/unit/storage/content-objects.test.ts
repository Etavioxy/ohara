import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-objects-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ContentObjectStore", () => {
  it("addresses content by SHA-256", async () => {
    const store = new ContentObjectStore(await root());

    const written = await store.write(Buffer.from("hello"));

    expect(written.sha256).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    expect(await store.read(written.sha256)).toEqual(Buffer.from("hello"));
  });

  it("is idempotent for identical content", async () => {
    const store = new ContentObjectStore(await root());

    const first = await store.write(Buffer.from("same"));
    const second = await store.write(Buffer.from("same"));

    expect(second.sha256).toBe(first.sha256);
    expect(second.created).toBe(false);
  });

  it("writes through a private temporary file and publishes atomically", async () => {
    const dir = await root();
    const store = new ContentObjectStore(dir);

    const written = await store.write(Buffer.from("atomic"));

    const mode = (await stat(written.path)).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(await readFile(written.path, "utf8")).toBe("atomic");
  });

  it("reports a missing object instead of returning empty content", async () => {
    const store = new ContentObjectStore(await root());

    await expect(store.read("0".repeat(64))).rejects.toThrow(/not found/);
  });

  it("collects only objects no manifest references", async () => {
    const store = new ContentObjectStore(await root());
    const kept = await store.write(Buffer.from("kept"));
    const dropped = await store.write(Buffer.from("dropped"));

    const collected = await store.collect(new Set([kept.sha256]));

    expect(collected).toEqual([dropped.sha256]);
    expect(await store.read(kept.sha256)).toEqual(Buffer.from("kept"));
    await expect(store.read(dropped.sha256)).rejects.toThrow(/not found/);
  });
});

/**
 * `docs/storage.md`: a backup "copies immutable objects, native sessions and reachable
 * Memory commits" and "A manifest binds the database cut, files, hashes and policy
 * metadata."
 *
 * The bundle used to be assembled with `objects: []`, so the manifest listed nothing and
 * the copy carried no payloads — a backup that reads as complete and restores nothing. A
 * caller cannot enumerate the objects itself either: the two-level layout is this store's
 * own arrangement.
 */
describe("listing the objects a backup copies", () => {
  it("reports every stored object by digest and locator", async () => {
    const dir = await root();
    const store = new ContentObjectStore(dir);
    const first = await store.write(Buffer.from("one"));
    const second = await store.write(Buffer.from("two"));

    const listed = await store.list();

    expect(listed.map((object) => object.sha256).sort()).toEqual([first.sha256, second.sha256].sort());
    // The locator is how a reader finds the payload, and it is the store's convention
    // rather than a string the caller composes.
    expect(listed[0]?.locator).toBe(`objects/${listed[0]!.sha256.slice(0, 2)}/${listed[0]!.sha256}`);
  });

  it("reports an empty store as empty rather than failing", async () => {
    const store = new ContentObjectStore(join(await root(), "not-created"));

    // A host that has written nothing yet still has a backup to make; it is simply empty.
    expect(await store.list()).toEqual([]);
  });

  it("skips a write in progress rather than publishing a partial payload", async () => {
    const dir = await root();
    const store = new ContentObjectStore(dir);
    const written = await store.write(Buffer.from("complete"));
    await mkdir(join(dir, written.sha256.slice(0, 2)), { recursive: true });
    await writeFile(join(dir, written.sha256.slice(0, 2), ".tmp-half-written"), "half");

    const listed = await store.list();

    // A temporary file is reachable by no digest; copying one would put a truncated object
    // into a bundle whose manifest claims every hash was verified.
    expect(listed.map((object) => object.sha256)).toEqual([written.sha256]);
  });
});
