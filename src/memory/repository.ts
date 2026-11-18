/**
 * The Git-backed Memory repository.
 *
 * `docs/memory.md` §Transactional writes: "One accepted modification
 * transaction produces one independent Git commit containing that transaction's
 * edits and rationale. The host invokes Git with argument arrays, stages only
 * the transaction's candidate tree and uses `commit-tree` to create the commit
 * without exposing an intermediate working tree. A private Git ref pins every
 * candidate before publication and every accepted commit afterward; the current
 * published revision is resolved from that ref, so Git alone decides which
 * revision readers see. A request ID maps to its candidate and commit, so retry
 * does not create another commit. Conflicting revisions return a conflict
 * without automatic overwrite or merge."
 *
 * Every invocation is an argument array; nothing is fed through a child's
 * stdin. Object content is hashed from a temporary file, and the candidate tree
 * is staged through a temporary index file so the repository's own index is
 * never touched.
 *
 * The repository lives beside the runtime rather than in the composition root:
 * the transaction flow it enforces is the Memory contract's own, and a second
 * copy of it in the CLI would drift from the contract.
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const PUBLISHED_REF = "refs/ohara/memory/published";

const candidateRef = (requestId: string): string => `refs/ohara/memory/candidates/${requestId}`;

export interface MemoryChangeRequest {
  requestId: string;
  expectedRepositoryRevision: string;
  edits: { documentId: string; expectedContentRef?: string; markdown?: string; delete?: true }[];
  rationale: string;
}

export interface MemoryRepositoryOptions {
  repositoryDirectory: string;
}

export class MemoryRepository {
  readonly #directory: string;

  constructor(options: MemoryRepositoryOptions) {
    this.#directory = options.repositoryDirectory;
  }

  async #git(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
    const { stdout } = await run("git", ["-C", this.#directory, ...args], {
      timeout: 10_000,
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    });
    return stdout.trim();
  }

  async #ensureRepository(): Promise<void> {
    try {
      await this.#git(["rev-parse", "--is-bare-repository"]);
    } catch {
      await run("git", ["init", "--bare", this.#directory], { timeout: 10_000 });
    }
  }

  async #publishedRevision(): Promise<string | undefined> {
    try {
      return await this.#git(["rev-parse", "--verify", `${PUBLISHED_REF}^{commit}`]);
    } catch {
      return undefined;
    }
  }

  /** Hashes content into the object store from a temporary file, never stdin. */
  async #blobOf(content: string): Promise<string> {
    const file = join(this.#directory, `.ohara-object-${randomUUID()}`);
    writeFileSync(file, content, "utf8");
    try {
      return await this.#git(["hash-object", "-w", file]);
    } finally {
      rmSync(file, { force: true });
    }
  }

  /**
   * Applies one accepted modification transaction.
   *
   * The flow is the contract's own: authorize, compare the expected revision,
   * stage the candidate tree through a temporary index, `commit-tree` it, pin
   * the candidate under the request's own ref, then advance the published ref.
   * A retry resolves the request's candidate instead of committing again.
   */
  async change(request: MemoryChangeRequest, authorize: (request: MemoryChangeRequest) => boolean): Promise<{ repositoryRevision: string }> {
    if (!authorize(request)) {
      throw new Error("the change is not authorized for this identity");
    }
    await this.#ensureRepository();

    // A retry maps to the candidate the request already produced: publishing it
    // again is idempotent, and a published candidate is answered as-is.
    const existingCandidate = await this.#git(["rev-parse", "--verify", `${candidateRef(request.requestId)}^{commit}`]).catch(
      () => undefined,
    );
    if (existingCandidate !== undefined) {
      const published = await this.#publishedRevision();
      if (published !== existingCandidate) {
        await this.#git(["update-ref", PUBLISHED_REF, existingCandidate]);
      }
      return { repositoryRevision: existingCandidate };
    }

    const published = await this.#publishedRevision();
    const expectedMatches =
      request.expectedRepositoryRevision === "unpublished" ? published === undefined : published === request.expectedRepositoryRevision;
    if (!expectedMatches) {
      // A conflict returns without automatic overwrite or merge: the caller
      // re-reads the published revision and decides again.
      throw new Error(
        `conflict: the repository is at ${published ?? "unpublished"}, not the expected ${request.expectedRepositoryRevision}`,
      );
    }

    // The candidate tree is staged through a temporary index, so the
    // repository's own index — and any working tree — is never touched.
    const indexFile = join(this.#directory, `.ohara-index-${randomUUID()}`);
    const indexEnv = { GIT_INDEX_FILE: indexFile };
    try {
      if (published !== undefined) {
        const baseTree = await this.#git(["rev-parse", `${published}^{tree}`]);
        await this.#git(["read-tree", baseTree], indexEnv);
      }
      for (const edit of request.edits) {
        const path = `${edit.documentId}.md`;
        if (edit.delete === true) {
          await this.#git(["update-index", "--force-remove", path], indexEnv);
          continue;
        }
        const blob = await this.#blobOf(edit.markdown ?? "");
        await this.#git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], indexEnv);
      }
      const tree = await this.#git(["write-tree"], indexEnv);
      const commit = await this.#git([
        "-c",
        "user.name=ohara",
        "-c",
        "user.email=ohara@host.invalid",
        "commit-tree",
        tree,
        ...(published === undefined ? [] : ["-p", published]),
        "-m",
        request.rationale,
      ]);
      // The candidate is pinned before publication, so recovery reproduces the
      // same commit identity from Git alone.
      await this.#git(["update-ref", candidateRef(request.requestId), commit]);
      await this.#git(["update-ref", PUBLISHED_REF, commit]);
      return { repositoryRevision: commit };
    } finally {
      rmSync(indexFile, { force: true });
    }
  }

  /** The document's content at the current published revision. */
  async read(documentId: string): Promise<string> {
    const published = await this.#publishedRevision();
    if (published === undefined) {
      throw new Error(`no published revision holds ${documentId}`);
    }
    return this.#git(["show", `${published}:${documentId}.md`]);
  }
}
