import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRepository } from "../../../src/memory/repository.js";

/**
 * `docs/views/global-search.md` §Query and result: "Date filters use the
 * object's recorded/created timestamp ... [and] `docs/storage.md` §Instants
 * require UTC RFC 3339 instants". A Memory revision's recorded instant is its
 * commit's own time — a commit identity is not a time, so search over Memory
 * needs the instant Git records.
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-memory-time-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("MemoryRepository commit instants", () => {
  it("reports each commit's recorded instant as RFC 3339", async () => {
    const repo = new MemoryRepository({ repositoryDirectory: await root() });

    await repo.change(
      {
        requestId: "request-1",
        expectedRepositoryRevision: "unpublished",
        edits: [{ documentId: "doc-1", markdown: "# Doc one" }],
        rationale: "record the doc",
      },
      () => true,
    );

    const [entry] = await repo.log();

    // A commit identity is opaque; the instant it recorded is a time.
    expect(entry?.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(Number.isNaN(Date.parse(entry!.recordedAt))).toBe(false);
  });
});
