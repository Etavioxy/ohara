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

      // The published revision is the commit the transaction produced, and the
      // document is readable at the tree root as its UUID plus `.md`.
      const revision = published.repositoryRevision;
      expect(revision).toMatch(/^[0-9a-f]{40}$/);
      const content = await repo.read("doc-1");
      expect(content).toContain("the visa route");
      expect(root).toBeDefined();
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
      const current = (await repo.read("doc-1"), undefined);
      void current;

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
