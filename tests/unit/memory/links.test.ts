import { describe, expect, it } from "vitest";
import { MemoryStore } from "../../../src/memory/store.js";
import { MemoryLinks } from "../../../src/memory/links.js";

async function seeded(): Promise<MemoryStore> {
  const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => true });
  await memory.change({
    requestId: "request-1",
    expectedRepositoryRevision: "0",
    edits: [
      {
        documentId: "doc-a",
        markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)",
      },
      { documentId: "doc-b", markdown: "# B\n\nno links" },
    ],
    rationale: "seed",
  });
  return memory;
}

describe("MemoryLinks", () => {
  it("extracts a directed link from a Markdown link with the ohara scheme", async () => {
    const memory = await seeded();
    const links = new MemoryLinks(memory);

    const outgoing = links.outgoing("doc-a");

    expect(outgoing).toEqual([{ sourceId: "doc-a", targetId: "doc-b", sourceRevision: memory.currentRevision() }]);
  });

  it("answers incoming references by reversing the stored relation without writing a reverse edge", async () => {
    const memory = await seeded();
    const links = new MemoryLinks(memory);

    const incoming = links.incoming("doc-b");

    expect(incoming.map((link) => link.sourceId)).toEqual(["doc-a"]);
    expect(links.outgoing("doc-b")).toEqual([]);
  });

  it("pins a historical revision when the link carries a revision query", async () => {
    const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => true });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-b", markdown: "# B" }],
      rationale: "seed",
    });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [
        {
          documentId: "doc-a",
          markdown: `# A\n\nsee [B](ohara://memory_revision/doc-b?revision=${first.repositoryRevision})`,
        },
      ],
      rationale: "link",
    });
    const links = new MemoryLinks(memory);

    const outgoing = links.outgoing("doc-a");

    expect(outgoing[0]?.targetRevision).toBe(first.repositoryRevision);
  });

  it("reports a broken target as unavailable without invalidating the source", async () => {
    const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => true });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-a", markdown: "# A\n\nsee [missing](ohara://memory_revision/doc-absent)" }],
      rationale: "seed",
    });
    const links = new MemoryLinks(memory);

    const navigation = links.navigate("doc-a", "doc-absent");

    expect(navigation.available).toBe(false);
    expect(await memory.read({ documentId: "doc-a" })).toMatchObject({ available: true });
  });

  it("does not leak the existence of a restricted incoming link through totals", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)" }],
      rationale: "seed",
    });
    const links = new MemoryLinks(memory);

    allowed = false;

    expect(links.incoming("doc-b")).toEqual([]);
  });

  it("does not disclose a restricted target through outgoing links", async () => {
    const memory = new MemoryStore({
      repositoryDirectory: "/tmp/memory",
      authorize: (documentId) => documentId !== "doc-b",
    });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)" }],
      rationale: "seed",
    });
    const links = new MemoryLinks(memory);

    // The source is readable, but the target is not: listing it would disclose
    // the target's identity.
    expect(links.outgoing("doc-a")).toEqual([]);
  });

  it("reports a restricted navigation target as unavailable", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [
        { documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)" },
        { documentId: "doc-b", markdown: "# B secret" },
      ],
      rationale: "seed",
    });
    const links = new MemoryLinks(memory);
    allowed = false;

    // Following a link is a read of the target, so it goes through the same gate
    // as a direct read.
    expect(links.navigate("doc-a", "doc-b")).toEqual({ available: false, targetId: "doc-b" });
  });

  it("replaces the outgoing set when the Markdown changes", async () => {
    const memory = await seeded();
    const links = new MemoryLinks(memory);
    const before = memory.currentRevision();
    const current = await memory.read({ documentId: "doc-a" });

    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: before,
      edits: [{ documentId: "doc-a", expectedContentRef: current.contentRef!, markdown: "# A\n\nno links now" }],
      rationale: "unlink",
    });

    expect(links.outgoing("doc-a")).toEqual([]);
  });

  it("keeps a document identifier stable across a title change", async () => {
    const memory = await seeded();
    const before = memory.currentRevision();
    const current = await memory.read({ documentId: "doc-b" });

    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: before,
      edits: [{ documentId: "doc-b", expectedContentRef: current.contentRef!, markdown: "# B renamed" }],
      rationale: "rename",
    });

    // The identifier is the one the caller used, not the title: a link written
    // before the rename still resolves to the same document.
    const links = new MemoryLinks(memory);
    expect(links.navigate("doc-a", "doc-b")).toMatchObject({ available: true, targetId: "doc-b" });
    expect((await memory.read({ documentId: "doc-b" })).markdown).toContain("B renamed");
  });
});
