import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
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
