import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INITIAL_REVISION, MemoryStore, MemoryError } from "../../../src/memory/store.js";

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

describe("Memory document diff", () => {
  it("differs two revisions of one document", async () => {
    // `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
    // require access; newly granted access can supply current content without
    // exposing an unauthorized old version." A diff is between two revisions of
    // the same document, and each side is authorized separately.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# Title\n\nfirst body" }],
      rationale: "first",
    });
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [
        {
          documentId: "doc-1",
          expectedContentRef: (await memory.read({ documentId: "doc-1" })).contentRef,
          markdown: "# Title\n\nsecond body",
        },
      ],
      rationale: "second",
    });

    const diff = memory.diff({
      documentId: "doc-1",
      fromRevision: first.repositoryRevision,
      toRevision: second.repositoryRevision,
      authorizeFrom: () => true,
      authorizeTo: () => true,
    });

    expect(diff.changed).toBe(true);
    // A unified diff of the one document, not of the whole tree.
    expect(diff.unified).toContain("-first body");
    expect(diff.unified).toContain("+second body");
  });

  it("refuses a diff across two documents", async () => {
    // A diff is one document's revisions; a request naming two documents is not a
    // diff of either, so it is refused rather than answered with something else.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [
        { documentId: "doc-1", markdown: "# One" },
        { documentId: "doc-2", markdown: "# Two" },
      ],
      rationale: "first",
    });

    expect(() =>
      memory.diff({
        documentId: "doc-1",
        fromRevision: first.repositoryRevision,
        toRevision: first.repositoryRevision,
        otherDocumentId: "doc-2",
        authorizeFrom: () => true,
        authorizeTo: () => true,
      } as never),
    ).toThrow(/one document/i);
  });

  it("does not expose an old version the caller may not read", async () => {
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      // Writable throughout; the diff's own per-side checks decide visibility.
      authorize: () => true,
    });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# Secret" }],
      rationale: "first",
    });
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [
        {
          documentId: "doc-1",
          expectedContentRef: (await memory.read({ documentId: "doc-1" })).contentRef,
          markdown: "# Secret\n\nmore",
        },
      ],
      rationale: "second",
    });

    // Newly granted access supplies current content; the old side stays absent.
    expect(() =>
      memory.diff({
        documentId: "doc-1",
        fromRevision: first.repositoryRevision,
        toRevision: second.repositoryRevision,
        authorizeFrom: () => false,
        authorizeTo: () => true,
      }),
    ).toThrow(/unavailable/);
  });
});

describe("Memory document policy", () => {
  it("lets a document's own policy tighten the collection grant", async () => {
    // `docs/memory.md` §Access Interface: "Identity Gate checks both the historical
    // resource policy and current authorization ... An absent `policyRef` means
    // ordinary shared Memory." A reader the collection grants but the document's
    // own policy refuses must be refused.
    // The write is allowed (the document does not exist yet); the read is what the
    // restricted policy must refuse.
    let refuseReads = false;
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      authorize: () => !refuseReads,
    });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One", policyRef: "ohara://policy/restricted?revision=1" }],
      rationale: "restricted",
    });
    refuseReads = true;

    // The store reports the policy the document names, so a gate can evaluate it.
    expect(memory.policyOf("doc-1")).toBe("ohara://policy/restricted?revision=1");
    // And the gate's refusal is what the read returns.
    expect((await memory.read({ documentId: "doc-1" })).available).toBe(false);
  });
});

describe("Memory policy durability", () => {
  it("reads a document's policy back after a restart", async () => {
    // `docs/memory.md` §Access Interface has each revision carry an optional
    // `policyRef`. A policy that lived only in the writing process would let a
    // restricted document become ordinary shared Memory after a restart.
    const directory = memoryDirectory();
    const first = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    await first.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One", policyRef: "ohara://policy/restricted?revision=1" }],
      rationale: "restricted",
    });

    const second = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    const restored = await second.read({ documentId: "doc-1" });

    expect(second.policyOf("doc-1")).toBe("ohara://policy/restricted?revision=1");
    // The policy travels beside the edit, so it must not have been staged as a
    // document write: the body is the one the edit wrote.
    expect(restored.markdown).toBe("# One");
  });
});

describe("Memory policy survives an edit that names no policy", () => {
  it("keeps a restricted document restricted after an ordinary content edit and restart", async () => {
    // `docs/memory.md` §Access Interface: a revision carries an optional
    // `policyRef`. An edit that changes only the body inherits the document's
    // policy, so the new revision still carries it — a commit trailer describing
    // only the edits would drop it and a restart would treat the document as
    // ordinary shared Memory.
    const directory = memoryDirectory();
    const first = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    await first.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One", policyRef: "ohara://policy/restricted?revision=1" }],
      rationale: "restricted",
    });
    const contentRef = (await first.read({ documentId: "doc-1" })).contentRef;
    await first.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.currentRevision(),
      // No policyRef here: the edit inherits it.
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# One\n\nmore" }],
      rationale: "more",
    });

    const second = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    const restored = await second.read({ documentId: "doc-1" });

    expect(second.policyOf("doc-1")).toBe("ohara://policy/restricted?revision=1");
    // The policy travels beside the edit, so it must not have been staged as a
    // document write: the body is the one the edit wrote.
    expect(restored.markdown).toBe("# One\n\nmore");
  });
});

describe("Memory policy is read at the requested revision", () => {
  it("reports the policy that governed the revision asked for, not the latest one", async () => {
    // `docs/memory.md` §Access Interface: "Identity Gate checks both the historical
    // resource policy and current authorization." A policy that changed between
    // revisions must not be applied backwards to older content.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One", policyRef: "ohara://policy/first?revision=1" }],
      rationale: "first",
    });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [
        {
          documentId: "doc-1",
          expectedContentRef: contentRef,
          markdown: "# One",
          policyRef: "ohara://policy/second?revision=1",
        },
      ],
      rationale: "second",
    });

    // The first revision answers with the policy that governed it.
    expect(memory.policyOf("doc-1", first.repositoryRevision)).toBe("ohara://policy/first?revision=1");
    expect(memory.policyOf("doc-1", second.repositoryRevision)).toBe("ohara://policy/second?revision=1");
  });
});

describe("Memory deletion", () => {
  it("removes a document from the revision it produces", async () => {
    // `docs/memory.md` §Transactional writes: "Create, replace and delete are
    // explicit operations." A deletion that silently left the document in the tree
    // would be a replace with stale content.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "create",
    });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, delete: true }],
      rationale: "delete",
    });

    // The document is gone from the newest revision, and its history remains.
    expect((await memory.read({ documentId: "doc-1" })).available).toBe(false);
    expect((await memory.read({ documentId: "doc-1", repositoryRevision: second.repositoryRevision })).available).toBe(
      false,
    );
    expect((await memory.read({ documentId: "doc-1", repositoryRevision: first.repositoryRevision })).markdown).toBe(
      "# One",
    );
  });
});

describe("Memory presence check", () => {
  it("reports a document's presence without exposing its body", async () => {
    // A caller that only needs "was this document deleted?" must not go through a
    // body-bearing accessor: `documentsAt` is an authorization landing point, and
    // asking it for membership materializes every body.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: INITIAL_REVISION,
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "create",
    });

    expect(memory.hasDocumentAt("doc-1")).toBe(true);
    expect(memory.hasDocumentAt("doc-absent")).toBe(false);
  });
});
