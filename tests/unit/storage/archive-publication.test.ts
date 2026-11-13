import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArchiveService } from "../../../src/storage/archive.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-archive-move-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  archive: ArchiveService;
  objects: ContentObjectStore;
  store: ExecutionStore;
  root: string;
}

async function harness(): Promise<Harness> {
  const dir = await root();
  const store = await ExecutionStore.open(dir);
  const objects = new ContentObjectStore(join(dir, "objects"));
  const archive = new ArchiveService({
    root: dir,
    objects,
    authorize: () => true,
    policyOfRecord: () => "probe-policy",
    publishLocator: (reference, bundleLocator) => {
      store.recordArchive({
        id: reference,
        manifestRef: "archives/manifest.json",
        bundleLocator,
        sha256: reference,
        state: "archived",
      });
    },
  });
  return { archive, objects, store, root: dir };
}

describe("archive publication", () => {
  it("records the archive row when the locator is published", async () => {
    const { archive, objects, store } = await harness();
    const written = await objects.write(Buffer.from("payload", "utf8"));

    await archive.archive({
      reference: "ohara://report/probe-1?revision=1",
      sha256: written.sha256,
      active: false,
      originalLocator: written.sha256,
    });

    expect(store.readArchive("ohara://report/probe-1?revision=1")).toMatchObject({
      id: "ohara://report/probe-1?revision=1",
      state: "archived",
    });

    await store.close();
  });

  it("moves the payload: the active copy is gone and the archive resolves it", async () => {
    const { archive, objects, store } = await harness();
    const written = await objects.write(Buffer.from("payload", "utf8"));
    const reference = "ohara://report/probe-1?revision=1";

    await archive.archive({
      reference,
      sha256: written.sha256,
      active: false,
      originalLocator: written.sha256,
    });

    // Archiving is a move, not a second copy: the active object is removed once
    // the bundle is verified and the locator is published.
    await expect(objects.read(written.sha256)).rejects.toThrow(/not found/);
    expect(await archive.resolve(reference)).toEqual(Buffer.from("payload", "utf8"));

    await store.close();
  });

  it("refuses to remove an active copy that was never published", async () => {
    const { archive, store } = await harness();

    await expect(archive.removeActiveCopy("ohara://report/probe-9?revision=1")).rejects.toThrow(
      /not published/,
    );

    await store.close();
  });

  it("keeps the active copy when publication did not complete", async () => {
    const { objects, store, root: dir } = await harness();
    const written = await objects.write(Buffer.from("payload", "utf8"));
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => true,
      policyOfRecord: () => "probe-policy",
      publishLocator: () => {
        throw new Error("the owning store refused the locator change");
      },
    });

    await expect(
      archive.archive({
        reference: "ohara://report/probe-1?revision=1",
        sha256: written.sha256,
        active: false,
        originalLocator: written.sha256,
      }),
    ).rejects.toThrow(/refused/);

    // The active copy is still there: a failed publication must not leave the
    // payload with no verified copy.
    expect(await objects.read(written.sha256)).toEqual(Buffer.from("payload", "utf8"));

    await store.close();
  });
});
