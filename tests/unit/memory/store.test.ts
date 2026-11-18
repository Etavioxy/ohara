import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStore, MemoryError } from "../../../src/memory/store.js";

/**
 * Each store gets its own repository directory: the Git-backed history is
 * shared through the directory, so two stores over one directory would see
 * each other's documents.
 */
const directories: string[] = [];

function memoryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), "ohara-memory-store-"));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function store(): MemoryStore {
  return new MemoryStore({
    repositoryDirectory: memoryDirectory(),
    authorize: () => true,
  });
}

describe("MemoryStore reads", () => {
  it("reads a document a separate process published", async () => {
    // `docs/memory.md` §Transactional writes: the published ref is what Git
    // alone decides readers see. A second store over the same directory is
    // what a restart looks like: it hydrates from the repository and reads
    // what the first process published.
    const directory = memoryDirectory();
    const first = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    await first.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "record a preference",
    });

    const second = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });

    const read = await second.read({ documentId: "doc-1" });

    expect(read.available).toBe(true);
    expect(read.markdown).toContain("prefers trains");
    expect(second.currentRevision()).toBe(first.currentRevision());
  });

  it("resolves a document at the latest published revision", async () => {    const memory = store();
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "record a preference",
    });

    const read = await memory.read({ documentId: "doc-1" });

    expect(read.markdown).toContain("prefers trains");
  });

  it("resolves a document at a requested published revision", async () => {
    const memory = store();
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "first",
    });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: first.contentRef, markdown: "# Travel\n\nprefers flights" }],
      rationale: "second",
    });

    const historical = await memory.read({ documentId: "doc-1", repositoryRevision: first.repositoryRevision });

    expect(historical.markdown).toContain("trains");
    expect(historical.markdown).not.toContain("flights");
  });

  it("makes denial and unavailability indistinguishable", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Secret" }],
      rationale: "x",
    });

    // Three different reasons to return nothing: the caller may not read the
    // document, the document does not exist, and the revision does not exist.
    allowed = false;
    const denied = await memory.read({ documentId: "doc-1" });
    allowed = true;
    const absentDocument = await memory.read({ documentId: "doc-absent" });
    const absentRevision = await memory.read({ documentId: "doc-1", repositoryRevision: "no-such-revision" });

    // The echoed document ID is the caller's own input; nothing else distinguishes
    // them.
    for (const result of [denied, absentDocument, absentRevision]) {
      expect(result.available).toBe(false);
      expect(result.markdown).toBeUndefined();
      expect(result.repositoryRevision).toBeUndefined();
    }
  });

  it("cannot restore revoked access by referring to an old revision", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => allowed });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Secret" }],
      rationale: "x",
    });

    allowed = false;

    const read = await memory.read({ documentId: "doc-1", repositoryRevision: first.repositoryRevision });

    expect(read.available).toBe(false);
  });

  it("treats an absent policyRef as ordinary shared memory still bounded by execution scope", async () => {
    const memory = store();
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Shared" }],
      rationale: "x",
    });

    const read = await memory.read({ documentId: "doc-1" });

    expect(read.policyRef).toBeUndefined();
    expect(read.available).toBe(true);
  });
});

describe("MemoryStore writes", () => {
  it("produces exactly one independent commit per accepted change", async () => {
    const memory = store();

    const result = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "record it",
    });

    expect(memory.commits(() => true)).toHaveLength(1);
    expect(result.repositoryRevision).toBe(memory.commits(() => true)[0]?.commit);
  });

  it("records the rationale in the commit", async () => {
    const memory = store();

    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "the user changed their travel preference",
    });

    expect(memory.commits(() => true)[0]?.rationale).toBe("the user changed their travel preference");
  });

  it("does not create a second commit when the same request ID is replayed", async () => {
    const memory = store();
    const request = {
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "x",
    };

    const first = await memory.change(request);
    const second = await memory.change(request);

    expect(second.repositoryRevision).toBe(first.repositoryRevision);
    expect(memory.commits(() => true)).toHaveLength(1);
  });

  it("returns a conflict for a stale expected repository revision", async () => {
    const memory = store();
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "x",
    });

    await expect(
      memory.change({
        requestId: "request-2",
        expectedRepositoryRevision: "0",
        edits: [{ documentId: "doc-1", markdown: "# Two" }],
        rationale: "y",
      }),
    ).rejects.toThrow(MemoryError);
  });

  it("rejects an edit that both replaces and deletes", async () => {
    const memory = store();

    await expect(
      memory.change({
        requestId: "request-1",
        expectedRepositoryRevision: "0",
        edits: [{ documentId: "doc-1", markdown: "# One", delete: true }],
        rationale: "x",
      }),
    ).rejects.toThrow(/replace and delete/);
  });

  it("rejects an empty change", async () => {
    const memory = store();

    await expect(
      memory.change({ requestId: "request-1", expectedRepositoryRevision: "0", edits: [], rationale: "x" }),
    ).rejects.toThrow(/empty/);
  });

  it("accepts a missing expected content only for creating an absent document", async () => {
    const memory = store();
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "x",
    });

    // The accepting half: a document that does not exist yet may be created
    // without naming expected content.
    const created = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-2", markdown: "# Two" }],
      rationale: "create",
    });
    expect(created.repositoryRevision).toBe(memory.currentRevision());

    // The rejecting half: replacing an existing document without naming its
    // expected content is refused.
    await expect(
      memory.change({
        requestId: "request-3",
        expectedRepositoryRevision: memory.currentRevision(),
        edits: [{ documentId: "doc-1", markdown: "# One again" }],
        rationale: "y",
      }),
    ).rejects.toThrow(/expected content/);
  });

  it("keeps the candidate invisible until publication", async () => {
    const memory = store();
    const observed: string[] = [];
    memory.subscribe((event) => observed.push(event.kind));

    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "x",
    });

    expect(observed).toEqual(["published"]);
  });

  it("does not rewind the published pointer when a historical revision is read", async () => {
    const memory = store();
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "x",
    });
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: first.contentRef, markdown: "# Two" }],
      rationale: "y",
    });

    await memory.read({ documentId: "doc-1", repositoryRevision: first.repositoryRevision });

    expect(memory.currentRevision()).toBe(second.repositoryRevision);
  });

  it("reauthorizes the pinned candidate's own edits on retry", async () => {
    // A retry that supplies different edits than the pinned candidate carries
    // is authorized against the CANDIDATE's edits: the pinned commit is what
    // publication would advance, so those are the documents whose access must
    // still hold.
    const directory = memoryDirectory();
    let allowDoc1 = true;
    const first = new MemoryStore({
      repositoryDirectory: directory,
      authorize: () => allowDoc1,
    });
    const created = await first.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "record a preference",
    });

    allowDoc1 = false;
    await expect(
      first.change({
        requestId: "request-1",
        expectedRepositoryRevision: created.repositoryRevision,
        edits: [{ documentId: "doc-2", markdown: "# Other" }],
        rationale: "a retry naming different documents",
      }),
    ).rejects.toThrow(/doc-1/);
  });
});
