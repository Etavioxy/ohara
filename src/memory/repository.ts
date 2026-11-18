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

/**
 * The policy trailer a commit carries.
 *
 * `docs/memory.md` §Access Interface: a revision's `policyRef` is optional, and an
 * absent one means ordinary shared Memory. Only a document that names a policy
 * needs a line, so the trailer is empty rather than a list of "none".
 */
function policyTrailer(policies: Map<string, string> | undefined): string {
  if (policies === undefined || policies.size === 0) return "";
  const lines = [...policies.entries()].map(([documentId, policyRef]) => `Ohara-Policy: ${documentId}\t${policyRef}`);
  return `\n\n${lines.join("\n")}`;
}

/** The policies a commit message names, by document. */
function policiesOfMessage(message: string): Map<string, string> {
  const policies = new Map<string, string>();
  for (const line of message.split("\n")) {
    const match = /^Ohara-Policy: ([^\t]+)\t([^\t]+)$/.exec(line);
    if (match !== null) policies.set(match[1]!, match[2]!);
  }
  return policies;
}

export interface MemoryChangeRequest {
  requestId: string;
  expectedRepositoryRevision: string;
  edits: {
    documentId: string;
    expectedContentRef?: string;
    markdown?: string;
    delete?: true;
    /**
     * The policy the document names after this edit.
     *
     * `docs/memory.md` §Access Interface has each revision carry an optional
     * `policyRef`, and the Identity Gate checks it. A policy that lived only in
     * the writer's memory would be lost on restart, so it travels with the commit
     * — the same place the rationale does — and hydration reads it back.
     */
    policyRef?: string;
  }[];
  rationale: string;
  /**
   * The policy set this revision carries, by document.
   *
   * `docs/memory.md` §Access Interface: each revision carries an optional
   * `policyRef`. It travels in the commit message rather than as an edit, because
   * an edit means "write this document" — describing a policy through one would
   * rewrite the body it is only meant to annotate.
   */
  policies?: Map<string, string>;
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

  /** The current published revision, or `undefined` before the first publication. */
  async publishedRevision(): Promise<string | undefined> {
    return this.#publishedRevision();
  }

  /**
   * The published commits, newest first.
   *
   * A hydration walks this list backwards to rebuild each revision's snapshot
   * from Git alone: the commit identity, its parent and its rationale are the
   * commit's own metadata.
   */
  async log(): Promise<
    { commit: string; parent: string; rationale: string; recordedAt: string; policies: Map<string, string> }[]
  > {
    const published = await this.#publishedRevision();
    if (published === undefined) return [];
    // `docs/storage.md` §Instants: recorded times are UTC RFC 3339. Git is asked
    // for the committer timestamp in seconds and it is converted here, because
    // `%cI` renders in the local offset and a date filter compares instants.
    // `%x1e` is the record separator: a commit body is multi-line, so a newline
    // would split one commit into several records.
    const listing = await this.#git(["log", "--format=%x1e%H%x00%p%x00%ct%x00%B", published]);
    return listing
      .split("\x1e")
      .filter((record) => record.length > 0)
      .map((record) => {
        const [commit, parent, recordedAt, fullMessage] = record.split("\x00");
        const rationale = (fullMessage ?? "").split("\n")[0] ?? "";
        const seconds = Number.parseInt(recordedAt ?? "", 10);
        return {
          commit: commit ?? "",
          parent: parent ?? "",
          recordedAt: Number.isNaN(seconds) ? "" : new Date(seconds * 1000).toISOString(),
          rationale,
          policies: policiesOfMessage(fullMessage ?? ""),
        };
      });
  }

  /**
   * One commit's recorded instant, as UTC RFC 3339.
   *
   * `docs/storage.md` §Instants: a recorded time is a UTC RFC 3339 instant. The
   * committer timestamp is the commit's own time — the same fact `log` reports —
   * and it is read from Git rather than from this process's clock so a retry of
   * the same request cannot record a second time for a commit that already
   * exists.
   */
  async recordedAtOf(commit: string): Promise<string> {
    const seconds = Number.parseInt((await this.#git(["show", "--format=%ct", "-s", commit])).trim(), 10);
    return Number.isNaN(seconds) ? "" : new Date(seconds * 1000).toISOString();
  }

  /** The documents a commit's tree holds, keyed by document id. */
  async documentsAt(commit: string): Promise<Map<string, string>> {
    const listing = await this.#git(["ls-tree", "-r", commit]);
    const documents = new Map<string, string>();
    for (const line of listing.split("\n")) {
      if (line.length === 0) continue;
      const path = line.split("\t")[1];
      if (path === undefined || !path.endsWith(".md")) continue;
      const documentId = path.slice(0, -3);
      documents.set(documentId, await this.#git(["show", `${commit}:${path}`]));
    }
    return documents;
  }

  /**
   * The edits a commit introduced, compared with its parent.
   *
   * The paths are the document identities; an added or modified path carries the
   * body it now holds, a removed one is a deletion.
   */
  /** The policies one commit names, by document. */
  async policiesOf(commit: string): Promise<Map<string, string>> {
    const message = await this.#git(["log", "-1", "--format=%B", commit]).catch(() => "");
    return policiesOfMessage(message);
  }

  async editsOf(commit: string): Promise<MemoryChangeRequest["edits"]> {
    // The root commit has no parent to diff against: everything in its tree is
    // an addition it introduced, and the authorization of a retry has to see
    // those documents rather than an empty edit set.
    const listing = await this.#git(["diff", "--name-status", `${commit}^`, commit]).catch(async () => {
      const treeListing = await this.#git(["ls-tree", "-r", commit]);
      return treeListing
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => `A\t${line.split("\t")[1]}`)
        .join("\n");
    });
    const edits: MemoryChangeRequest["edits"] = [];
    for (const line of listing.split("\n")) {
      if (line.length === 0) continue;
      const [status, path] = line.split("\t");
      if (path === undefined || !path.endsWith(".md")) continue;
      const documentId = path.slice(0, -3);
      if (status === "D") {
        edits.push({ documentId, delete: true });
        continue;
      }
      const content = await this.#git(["show", `${commit}:${path}`]);
      edits.push({ documentId, markdown: content });
    }
    return edits;
  }

  /** The request IDs whose candidates are pinned, mapped to their commits. */
  async candidates(): Promise<Map<string, string>> {
    const listing = await this.#git(["for-each-ref", "--format=%(refname)%x00%(objectname)", "refs/ohara/memory/candidates/"]).catch(
      () => "",
    );
    const candidates = new Map<string, string>();
    for (const line of listing.split("\n")) {
      if (line.length === 0) continue;
      const [refname, objectname] = line.split("\x00");
      const requestId = refname?.replace("refs/ohara/memory/candidates/", "");
      if (requestId === undefined || requestId.length === 0 || objectname === undefined) continue;
      candidates.set(requestId, objectname);
    }
    return candidates;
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
      if (published === existingCandidate) {
        // The crash left the candidate published; the retry is the same head.
        return { repositoryRevision: existingCandidate };
      }
      // A retry finishes the publication its own crash left pending — but only
      // onto the base the candidate was built on: the compare-and-swap old
      // value is the candidate's parent, so another request that published
      // meanwhile makes the swap fail and the retry is a conflict, not a reset
      // to the older head.
      const base = await this.#git(["rev-parse", `${existingCandidate}^`]).catch(() => undefined);
      try {
        await this.#git(["update-ref", PUBLISHED_REF, existingCandidate, base ?? ""]);
      } catch {
        throw new Error(`conflict: the repository is at ${published ?? "unpublished"}, not the candidate's base`);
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
          // `--force-remove` needs a work tree, and the Memory repository is bare:
          // removal is expressed through `update-index --cacheinfo 0` with an
          // empty blob, which is what stages a deletion in a bare repository.
          // `--force-remove` needs a work tree, and this repository is bare.
          // Removing through a zero-mode `--index-info` entry is what stages a
          // deletion in a bare repository; the entry is fed on stdin, which
          // `execFile` cannot do, so it goes through a temporary file that
          // `#git` reads back and passes on the command line.
          await this.#git(["rm", "--cached", "--ignore-unmatch", path], indexEnv);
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
        // The rationale is the subject and the policies are a trailer, so a commit
        // still has one human-readable summary line and the metadata hydration
        // needs is beside it.
        `${request.rationale}${policyTrailer(request.policies)}`,
      ]);
      // The candidate is pinned before publication, so recovery reproduces the
      // same commit identity from Git alone.
      await this.#git(["update-ref", candidateRef(request.requestId), commit]);
      // The publication is a compare-and-swap on the published ref: two writers
      // that both passed the revision check cannot both advance it — the second
      // update-ref fails because the ref no longer names the base it expected,
      // which is the conflict the contract returns instead of a silent
      // overwrite. An unpublished base is guarded with the empty old value.
      if (published === undefined) {
        await this.#git(["update-ref", PUBLISHED_REF, commit, ""]);
      } else {
        await this.#git(["update-ref", PUBLISHED_REF, commit, published]);
      }
      return { repositoryRevision: commit };
    } finally {
      rmSync(indexFile, { force: true });
    }
  }

  /** The document's content at the current published revision. */
  async #readPublished(documentId: string): Promise<string> {
    const published = await this.#publishedRevision();
    if (published === undefined) {
      throw new Error(`no published revision holds ${documentId}`);
    }
    return this.#git(["show", `${published}:${documentId}.md`]);
  }
}
