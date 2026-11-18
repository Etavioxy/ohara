import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArchiveService, ArchiveError } from "../../../src/storage/archive.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-archive-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function service(): Promise<{ service: ArchiveService; objects: ContentObjectStore; root: string }> {
  const dir = await root();
  const objects = new ContentObjectStore(join(dir, "objects"));
  return {
    service: new ArchiveService({
      root: dir,
      objects,
      authorize: () => true,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    }),
    objects,
    root: dir,
  };
}

describe("ArchiveService", () => {
  it("archives an inactive payload and resolves it by its original reference", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("inactive report"));

    const archived = await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    expect(archived.state).toBe("archived");
    expect(await archive.resolve("ohara://report/report-1?revision=1")).toEqual(Buffer.from("inactive report"));
  });

  it("refuses to archive an active payload in place", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("live session"));

    await expect(
      archive.archive({
        reference: "ohara://session_entry/session-1/entry-1?revision=1",
        sha256: stored.sha256,

        active: true,
        originalLocator: "objects/original",
      }),
    ).rejects.toThrow(ArchiveError);
  });

  it("keeps the access policy with the archived reference", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("restricted"));

    await archive.archive({
      reference: "ohara://probe/probe-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    // The policy comes from the record, not from the caller.
    expect(archive.policyOf("ohara://probe/probe-1?revision=1")).toBe("ohara://policy/record?revision=1");
  });

  it("rejects a manifest whose member hash does not match", async () => {
    const { service: archive, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("original"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    // Rewrite the bundle with different content under the same member name, so the
    // bundle stays readable and the member hash is what fails.
    const bundle = archive.bundlePathOf("ohara://report/report-1?revision=1");
    await archive.writeBundle(bundle, [{ name: stored.sha256, content: Buffer.from("tampered") }]);

    await expect(archive.resolve("ohara://report/report-1?revision=1")).rejects.toThrow(/hash/);
    expect(dir).toBeDefined();
  });

  it("rejects an archive containing an absolute path member", async () => {
    const { service: archive, root: dir } = await service();
    const malicious = join(dir, "malicious.tar.gz");
    await mkdir(join(dir, "staging"), { recursive: true });
    await writeFile(join(dir, "staging", "payload"), Buffer.from("x"));
    await archive.writeBundle(malicious, [{ name: "/etc/passwd", content: Buffer.from("x") }]);

    await expect(archive.restoreBundle(malicious, join(dir, "restored"))).rejects.toThrow(/absolute/);
  });

  it("rejects an archive containing a traversal member", async () => {
    const { service: archive, root: dir } = await service();
    const malicious = join(dir, "traversal.tar.gz");
    const destination = join(dir, "restored");
    await archive.writeBundle(malicious, [{ name: "../../escape", content: Buffer.from("x") }]);

    await expect(archive.restoreBundle(malicious, destination)).rejects.toThrow(/traversal/);
    // `docs/storage.md` §Archive: the refusal happens "before writing the staging
    // directory". A check that only asserts the throw cannot tell that apart from a
    // refusal that had already created the directory it was about to write into.
    expect(existsSync(destination)).toBe(false);
  });

  it("rejects an archive containing a link member", async () => {
    const { service: archive, root: dir } = await service();
    const malicious = join(dir, "link.tar.gz");
    await archive.writeBundle(malicious, [
      { name: "link", content: Buffer.from(""), type: "symlink", linkTarget: "/etc/passwd" },
    ]);

    await expect(archive.restoreBundle(malicious, join(dir, "restored"))).rejects.toThrow(/link/);
  });

  it("extracts only the members the manifest declares", async () => {
    const { service: archive, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("payload"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    const restored = await archive.restoreBundle(
      archive.bundlePathOf("ohara://report/report-1?revision=1"),
      join(dir, "restored"),
    );

    expect(await readFile(join(restored, stored.sha256), "utf8")).toBe("payload");
  });

  it("refuses to extract a member the manifest does not declare", async () => {
    const { service: archive, objects, root: dir } = await service();
    const stored = await objects.write(Buffer.from("payload"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    const injected = join(dir, "injected.tar.gz");
    await archive.writeBundle(injected, [
      { name: stored.sha256, content: Buffer.from("payload") },
      { name: "extra.txt", content: Buffer.from("smuggled") },
    ]);

    await expect(archive.restoreBundle(injected, join(dir, "restored"))).rejects.toThrow(/not declared/);
  });

  it("refuses to resolve an archived reference the caller may not read", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    let readable = true;
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => readable,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    });
    const stored = await objects.write(Buffer.from("restricted"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });

    // The move itself was authorized; the read afterwards is not.
    readable = false;
    await expect(archive.resolve("ohara://report/report-1?revision=1")).rejects.toThrow(/not archived/);
  });

  it("refuses to archive a session entry or a memory revision in place", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("live"));

    for (const reference of [
      "ohara://session_entry/session-1/entry-1?revision=1",
      "ohara://memory_revision/memory-1?revision=abc",
    ]) {
      await expect(
        archive.archive({
          reference,
          sha256: stored.sha256,

          active: false,
          originalLocator: "objects/original",
        }),
      ).rejects.toThrow(/never archived in place/);
    }
  });

  it("records the original locator in the manifest", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("moved"));

    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/aa/moved",
    });

    expect(archive.originalLocatorOf("ohara://report/report-1?revision=1")).toBe("objects/aa/moved");
  });

  it("recovers an interrupted move from the manifest", async () => {
    const { service: archive, objects, root } = await service();
    const stored = await objects.write(Buffer.from("interrupted"));

    await archive.archive({
      reference: "ohara://report/report-2?revision=1",
      sha256: stored.sha256,

      active: false,
      originalLocator: "objects/original",
    });
    await archive.simulateInterruptedPublication("ohara://report/report-2?revision=1");

    // A restarted host holds no entries, so the recovered state has to come from
    // the manifest the interrupted process wrote. Reusing the live service would
    // leave `recover` reading its own in-memory entry and prove nothing about
    // what a restart sees.
    const restarted = new ArchiveService({
      root,
      objects,
      authorize: () => true,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    });

    const recovered = await restarted.recover();

    expect(recovered).toContain("ohara://report/report-2?revision=1");
    expect(await restarted.resolve("ohara://report/report-2?revision=1")).toEqual(Buffer.from("interrupted"));
  });
});

describe("ArchiveService archive refusal", () => {
  it("refuses before moving anything when the caller may not archive", async () => {
    // `docs/storage.md` §Archive: the host "writes and verifies the complete bundle,
    // publishes locator changes transactionally, then removes redundant active payload
    // copies". The authorization used to be asked at that last removal, so a refusal
    // arrived after the bundle existed and the manifest said `archived`: the caller was
    // told the archive failed while it had already happened and the active copy stayed.
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => false,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    });
    const stored = await objects.write(Buffer.from("payload"));

    await expect(
      archive.archive({
        reference: "ohara://report/report-unauthorized?revision=1",
        sha256: stored.sha256,
        active: false,
        originalLocator: "objects/original",
      }),
    ).rejects.toThrow(/^reference is not archived: ohara:\/\/report\/report-unauthorized\?revision=1$/);

    // Nothing moved: no manifest was written, so a later caller reads the archive as
    // empty rather than as holding an entry whose active copy is still there.
    expect(existsSync(join(dir, "archives", "manifest.json"))).toBe(false);
  });
});

describe("ArchiveService authorization", () => {
  it("refuses to hand out a bundle path the caller may not read", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    let allowed = true;
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => allowed,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    });
    const stored = await objects.write(Buffer.from("restricted"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,
      active: false,
      originalLocator: "objects/original",
    });

    allowed = false;

    // The refusal names the reference it refused. A message ending in an empty suffix
    // tells a caller which rule fired but not which of its references did, and every
    // archive refusal carries the same shape.
    expect(() => archive.bundlePathOf("ohara://report/report-1?revision=1"))
      .toThrow(/^reference is not archived: ohara:\/\/report\/report-1\?revision=1$/);
  });

  it("refuses to restore a bundle whose declared member the caller may not read", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    let allowed = true;
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => allowed,
      policyOfRecord: () => "ohara://policy/record?revision=1",
    });
    const stored = await objects.write(Buffer.from("restricted"));
    await archive.archive({
      reference: "ohara://report/report-1?revision=1",
      sha256: stored.sha256,
      active: false,
      originalLocator: "objects/original",
    });
    const bundle = join(dir, "archives", `${stored.sha256}.tar.gz`);

    allowed = false;

    await expect(archive.restoreBundle(bundle, join(dir, "restored"))).rejects.toThrow(/not readable/);
  });

  it("refuses to remove an active copy that was never published", async () => {
    const { service: archive, objects } = await service();
    const stored = await objects.write(Buffer.from("unpublished"));

    await expect(archive.removeActiveCopy("ohara://report/absent?revision=1")).rejects.toThrow(/not published/);
    expect(await objects.read(stored.sha256)).toEqual(Buffer.from("unpublished"));
  });

  it("refuses to archive a reference whose policy cannot be resolved", async () => {
    const dir = await root();
    const objects = new ContentObjectStore(join(dir, "objects"));
    const archive = new ArchiveService({
      root: dir,
      objects,
      authorize: () => true,
      policyOfRecord: () => undefined,
    });
    const stored = await objects.write(Buffer.from("x"));

    await expect(
      archive.archive({
        reference: "ohara://report/report-1?revision=1",
        sha256: stored.sha256,
        active: false,
        originalLocator: "objects/original",
      }),
    ).rejects.toThrow(/no resolvable policy/);
  });
});
