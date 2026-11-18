import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../../../src/memory/repository.js";

/**
 * `docs/memory.md` §Transactional writes: "One accepted modification
 * transaction produces one independent Git commit containing that transaction's
 * edits and rationale. The host invokes Git with argument arrays, stages only
 * the transaction's candidate tree and uses `commit-tree` to create the commit
 * without exposing an intermediate working tree. A private Git ref pins every
 * candidate before publication and every accepted commit afterward; the current
 * published revision is resolved from that ref ... A request ID maps to its
 * candidate and commit, so retry does not create another commit. Conflicting
 * revisions return a conflict without automatic overwrite or merge."
 */

function repository(): { repo: MemoryRepository; root: string } {
  const root = mkdtempSync(join(tmpdir(), "ohara-memory-"));
  return { repo: new MemoryRepository({ repositoryDirectory: root }), root };
}

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

describe("MemoryRepository", () => {
  it("publishes one accepted change as one independent commit", async () => {
    const { repo, root } = repository();
    try {
      const change = {
        requestId: "request-1",
        expectedRepositoryRevision: "unpublished",
        edits: [{ documentId: "doc-1", markdown: "# Doc one\n\nthe visa route" }],
        rationale: "record the visa route",
      };

      const published = await repo.change(change, () => true);

      // "One independent Git commit": the identity matches the published ref,
      // the history holds exactly that one commit, it has no parent (nothing
      // else was folded into it), it carries the transaction's rationale and
      // its edits — the digest shape alone would pass for any 40-hex string.
      expect((await repo.log()).map((commit) => commit.commit)).toEqual([published.repositoryRevision]);
      expect(await repo.publishedRevision()).toBe(published.repositoryRevision);
      expect((await repo.log())[0]).toMatchObject({ parent: "", rationale: "record the visa route" });
      expect(await repo.editsOf(published.repositoryRevision)).toEqual([
        { documentId: "doc-1", markdown: "# Doc one\n\nthe visa route" },
      ]);
      expect([...(await repo.documentsAt(published.repositoryRevision)).keys()]).toEqual(["doc-1"]);
    } finally {
      cleanup(root);
    }
  });

  it("does not create a second commit when the same request is retried", async () => {
    const { repo, root } = repository();
    try {
      const change = {
        requestId: "request-1",
        expectedRepositoryRevision: "unpublished",
        edits: [{ documentId: "doc-1", markdown: "# Doc one\n\nthe visa route" }],
        rationale: "record the visa route",
      };
      const first = await repo.change(change, () => true);
      const second = await repo.change(change, () => true);

      expect(second.repositoryRevision).toBe(first.repositoryRevision);
    } finally {
      cleanup(root);
    }
  });

  it("returns a conflict instead of overwriting when the expected revision is stale", async () => {
    const { repo, root } = repository();
    try {
      await repo.change(
        {
          requestId: "request-1",
          expectedRepositoryRevision: "unpublished",
          edits: [{ documentId: "doc-1", markdown: "# Doc one\n\nthe visa route" }],
          rationale: "first",
        },
        () => true,
      );

      await expect(
        repo.change(
          {
            requestId: "request-2",
            expectedRepositoryRevision: "unpublished",
            edits: [{ documentId: "doc-1", markdown: "# Doc one\n\noverwritten" }],
            rationale: "second",
          },
          () => true,
        ),
      ).rejects.toThrow(/conflict/);
    } finally {
      cleanup(root);
    }
  });
});
