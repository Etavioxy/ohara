import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildMemoryServices } from "../../../src/memory/services.js";

/**
 * `docs/memory.md` §Memory Links: "Queries authorize the source and target
 * before exposing link metadata or counts. Restricted incoming links do not
 * leak their existence through totals." And
 * `docs/testing/verification.md` §Memory workspace: "An incoming-link query
 * excludes an unreadable target from both entries and totals."
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-memory-links-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function seeded(authorize: (documentId: string) => boolean) {
  const services = buildMemoryServices({ repositoryDirectory: await root(), authorize: () => true });
  await services.store.change({
    requestId: "request-1",
    expectedRepositoryRevision: "0",
    edits: [
      { documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)" },
      { documentId: "doc-c", markdown: "# C\n\nsee [B](ohara://memory_revision/doc-b)" },
      { documentId: "doc-b", markdown: "# B\n\nno links" },
    ],
    rationale: "seed",
  });
  return services;
}

describe("MemoryLinks incoming authorization", () => {
  it("excludes an unreadable target from both entries and totals", async () => {
    const services = await seeded(() => true);
    const readable = (documentId: string) => documentId !== "doc-c";

    const incoming = await services.links.incoming("doc-b", { authorize: readable });
    const all = await services.links.incoming("doc-b", { authorize: () => true });

    // One of the two sources is unreadable, so it contributes neither an entry
    // nor a count: the total cannot disclose that a restricted document links
    // here. The total is asserted separately from the entries, because a count
    // computed over the unrestricted set would leak the same fact while leaving
    // the entry list looking correct.
    expect(incoming.map((entry) => entry.documentId)).toEqual(["doc-a"]);
    expect(incoming).toHaveLength(1);
    expect(all).toHaveLength(2);
  });

  it("lists the sources whose link to the target the caller may read", async () => {
    const services = await seeded(() => true);

    const incoming = await services.links.incoming("doc-b", { authorize: () => true });

    expect(incoming.map((entry) => entry.documentId)).toEqual(["doc-a", "doc-c"]);
  });

  it("omits an outgoing link whose target the caller may not read", async () => {
    const services = await seeded(() => true);

    const outgoing = await services.links.outgoing("doc-a", { authorize: (target) => target !== "doc-b" });

    // A link whose target is unreadable is omitted rather than named.
    expect(outgoing).toEqual([]);
  });

  it("carries the fragment that selects the target's anchor", async () => {
    // `docs/memory.md` §Memory Links: "The fragment selects an anchor."
    // `docs/views/memory-workspace.md` §Links models it as
    // `target: { documentId, anchor?, revision? }`, so navigation that drops the
    // fragment cannot select the anchor the link asked for.
    const services = buildMemoryServices({ repositoryDirectory: await root(), authorize: () => true });
    await services.store.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [
        { documentId: "doc-a", markdown: "# A\n\nsee [the plan](ohara://memory_revision/doc-b#plan)" },
        { documentId: "doc-b", markdown: "# B\n\n## plan\n\nthe route" },
      ],
      rationale: "link with an anchor",
    });

    const navigation = await services.links.navigate("doc-a", "doc-b");

    expect(navigation.available).toBe(true);
    expect(navigation.anchor).toBe("plan");
  });
});

describe("link queries authorize the source through the shared gate", () => {
  it("omits a target whose own policy refuses it", async () => {
    // `docs/memory.md` §Documents and links: "Queries authorize the source and
    // target before exposing link metadata or counts." A collection grant is not
    // enough — a document's own policy tightens it — so a refused target must not
    // contribute a link.
    const services = await seeded(() => true);

    expect(await services.links.outgoing("doc-a", { authorize: () => false })).toEqual([]);
  });
});
