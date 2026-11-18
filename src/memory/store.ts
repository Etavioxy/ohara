/**
 * Owns Markdown Memory and its change history.
 *
 * Reads resolve a document at a requested published revision or at the latest
 * published revision. The Identity Gate is the injected `authorize` callback: it
 * receives the document identity and the revision being read, so it can check
 * both the policy that applied when the content was published and the current
 * authorization. Referring to an old revision therefore cannot restore revoked
 * access, provided the callback resolves the historical policy itself.
 *
 * One accepted modification transaction produces one independent Git commit
 * containing that transaction's edits and rationale. The candidate is invisible
 * to readers until publication. The history lives in the Git repository that
 * `repositoryDirectory` names: the published ref is what Git alone decides
 * readers see, and this store mirrors it — hydrated from the repository when the
 * store is constructed, and extended when a change is accepted. The transaction
 * semantics (conflict, content references, authorization ordering) are the
 * store's own; the commit mechanics are the repository's.
 */

import { createHash } from "node:crypto";
import { MemoryRepository } from "./repository.js";

export interface MemoryRevision {
  documentId: string;
  repositoryRevision: string;
  contentRef: string;
  policyRef?: string;
}

export interface MemoryEdit {
  documentId: string;
  expectedContentRef?: string;
  markdown?: string;
  delete?: true;
  /**
   * The policy this document names after the edit.
   *
   * `docs/memory.md` §Access Interface: "An absent `policyRef` means ordinary
   * shared Memory." Without a way to name one, the field could exist and never be
   * set, so a document could not be restricted at all.
   */
  policyRef?: string;
}

export interface MemoryChange {
  requestId: string;
  expectedRepositoryRevision: string;
  edits: MemoryEdit[];
  rationale: string;
}

export interface MemoryReadResult {
  available: boolean;
  documentId: string;
  markdown?: string;
  repositoryRevision?: string;
  contentRef?: string;
  policyRef?: string;
}

export interface MemoryCommit {
  commit: string;
  parent: string;
  rationale: string;
  /** The commit's own recorded instant, as UTC RFC 3339. */
  recordedAt: string;
  edits: MemoryEdit[];
}

export interface MemoryStoreOptions {
  repositoryDirectory: string;
  /** Current authorization for a document; denial and unavailability look alike. */
  authorize(documentId: string, repositoryRevision?: string): boolean;
}

export type MemoryEvent = { kind: "published"; commit: string; repositoryRevision: string };

export class MemoryError extends Error {
  readonly code:
    | "conflict"
    | "invalid_change"
    | "unavailable"
    | "unknown_revision"
    | "unknown_delivery"
    | "unknown_subscription";

  constructor(code: MemoryError["code"], message: string) {
    super(message);
    this.name = "MemoryError";
    this.code = code;
  }
}

export interface DocumentState {
  markdown: string;
  contentRef: string;
  policyRef?: string;
}

interface RevisionSnapshot {
  commit: string;
  parent: string;
  rationale: string;
  /** The commit's own recorded instant, as UTC RFC 3339. */
  recordedAt: string;
  edits: MemoryEdit[];
  documents: Map<string, DocumentState>;
}

/** The revision before any change; a named constant so callers do not spell it. */
export const INITIAL_REVISION = "0";

const contentRefOf = (markdown: string): string => createHash("sha256").update(markdown).digest("hex");

/**
 * A unified diff of one document's two states.
 *
 * An absent side is an empty document, which is how a creation or a deletion is
 * expressed. The body is compared line by line; a richer algorithm would be a
 * different display, not a different fact.
 */
function unifiedDiffOf(documentId: string, before: string | undefined, after: string | undefined): string {
  const beforeLines = (before ?? "").split("\n");
  const afterLines = (after ?? "").split("\n");
  const lines: string[] = [`--- a/${documentId}`, `+++ b/${documentId}`];
  // The common prefix is context; everything after the first difference is
  // expressed as removals then additions, which is the smallest useful shape for
  // a document body.
  let common = 0;
  while (common < beforeLines.length && common < afterLines.length && beforeLines[common] === afterLines[common]) {
    common += 1;
  }
  if (common > 0) lines.push(`@@ context @@`, ` ${beforeLines.slice(0, common).join("\n ")}`);
  for (const line of beforeLines.slice(common)) lines.push(`-${line}`);
  for (const line of afterLines.slice(common)) lines.push(`+${line}`);
  return lines.join("\n");
}

export class MemoryStore {
  readonly #options: MemoryStoreOptions;
  readonly #repository: MemoryRepository;
  readonly #revisions: RevisionSnapshot[] = [];
  readonly #commitByRequest = new Map<string, string>();
  readonly #listeners = new Set<(event: MemoryEvent) => void>();
  #published = INITIAL_REVISION;
  #hydration?: Promise<void>;

  constructor(options: MemoryStoreOptions) {
    this.#options = options;
    this.#repository = new MemoryRepository({ repositoryDirectory: options.repositoryDirectory });
    // The revision before any change is part of the store's own history: a
    // subscription may compare against it, and the first Git commit's parent is
    // this revision.
    this.#revisions.push({
      commit: INITIAL_REVISION,
      parent: "",
      rationale: "initial",
      recordedAt: "",
      edits: [],
      documents: new Map(),
    });
  }

  /**
   * Hydrates the mirror from the repository, once.
   *
   * The published ref is what Git alone decides readers see, so the store's
   * view of the history is rebuilt from it: the commit list, each commit's
   * documents and each commit's edits. A candidate pinned by a request whose
   * publication never finished is adopted too, so a retry can finish it.
   */
  #hydrate(): Promise<void> {
    this.#hydration ??= this.#hydrateNow();
    return this.#hydration;
  }

  async #hydrateNow(): Promise<void> {
    const published = await this.#repository.publishedRevision();
    if (published === undefined) return;
    const log = await this.#repository.log();
    for (const entry of [...log].reverse()) {
      this.#revisions.push(
        await this.#snapshotOf(
          entry.commit,
          entry.parent === "" ? INITIAL_REVISION : entry.parent,
          entry.rationale,
          entry.recordedAt,
          entry.policies,
        ),
      );
    }
    this.#published = published;
    for (const [requestId, commit] of await this.#repository.candidates()) {
      this.#commitByRequest.set(requestId, commit);
    }
  }

  /** Mirrors one Git commit into the store's snapshot list. */
  async #snapshotOf(
    commit: string,
    parent: string,
    rationale: string,
    recordedAt: string,
    policies?: Map<string, string>,
  ): Promise<RevisionSnapshot> {
    const documents = new Map<string, DocumentState>();
    for (const [documentId, markdown] of await this.#repository.documentsAt(commit)) {
      // The policy travels with the commit, so a restart reads the restriction
      // back rather than treating a restricted document as ordinary shared Memory.
      const policyRef = policies?.get(documentId);
      documents.set(documentId, {
        markdown,
        contentRef: contentRefOf(markdown),
        ...(policyRef === undefined ? {} : { policyRef }),
      });
    }
    return {
      commit,
      parent,
      rationale,
      recordedAt,
      edits: await this.#repository.editsOf(commit),
      documents,
    };
  }

  /**
   * The recorded instant of one published revision, as UTC RFC 3339.
   *
   * The unified search filters Memory objects by their recorded time
   * (`docs/views/global-search.md` §Query and result), so a caller needs the
   * instant of a revision rather than its commit identity.
   */
  recordedAtOf(revision: string): string | undefined {
    return this.#revisions.find((candidate) => candidate.commit === revision)?.recordedAt;
  }

  /**
   * The current published revision.
   *
   * The revision is the identity of the latest accepted commit, which the
   * published ref carries.
   */
  currentRevision(): string {
    return this.#published;
  }

  /**
   * Every published revision, oldest first.
   *
   * A caller that needs to compare two revisions — a subscription deciding
   * whether an acknowledgement moves the cursor forward — needs the order, not
   * just the identities.
   */
  revisionOrder(): string[] {
    return this.#revisions.map((revision) => revision.commit);
  }

  /**
   * The published commits, with the edits the caller may read.
   *
   * An edit carries the document body, so the list is an authorization landing
   * point: an edit to a document the caller may not read is absent rather than
   * redacted, and a deleted document's body does not survive here after its
   * access is revoked.
   */
  commits(authorize: (documentId: string) => boolean): MemoryCommit[] {
    return this.#revisions
      .filter((revision) => revision.commit !== INITIAL_REVISION)
      .map((revision) => ({
        commit: revision.commit,
        parent: revision.parent,
        rationale: revision.rationale,
        recordedAt: revision.recordedAt,
        edits: revision.edits
          .filter((edit) => authorize(edit.documentId))
          .map((edit) => ({ ...edit })),
      }));
  }

  subscribe(listener: (event: MemoryEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Reads a document at a published revision.
   *
   * Denial and unavailability return the same result, and an old revision
   * cannot restore revoked access.
   */
  async read(input: { documentId: string; repositoryRevision?: string }): Promise<MemoryReadResult> {
    await this.#hydrate();
    const unavailable: MemoryReadResult = { available: false, documentId: input.documentId };
    if (!this.#options.authorize(input.documentId, input.repositoryRevision)) {
      return unavailable;
    }

    const revision = input.repositoryRevision ?? this.#published;
    const snapshot = this.#revisions.find((candidate) => candidate.commit === revision);
    if (snapshot === undefined) return unavailable;
    const document = snapshot.documents.get(input.documentId);
    if (document === undefined) return unavailable;

    return {
      available: true,
      documentId: input.documentId,
      markdown: document.markdown,
      repositoryRevision: snapshot.commit,
      contentRef: document.contentRef,
      ...(document.policyRef === undefined ? {} : { policyRef: document.policyRef }),
    };
  }

  /**
   * Applies one modification transaction.
   *
   * Order: compare the expected repository revision, authorize each edited
   * document, build the candidate, then publish it as one commit. Authorization
   * runs before the conflict is reported, so an unauthorized caller cannot learn
   * from a conflict whether the published revision has moved. The commit
   * mechanics are the repository's, and the repository re-checks the conflict
   * against the published ref, so an out-of-band repository change stops the
   * write instead of being silently discarded.
   */
  async change(change: MemoryChange): Promise<MemoryRevision> {
    await this.#hydrate();
    const recorded = this.#commitByRequest.get(change.requestId);
    if (recorded !== undefined) {
      // The request already produced a candidate. The repository publishes it
      // idempotently — a crash between pinning the candidate and publication
      // finishes here — but the publication transaction "rechecks authority":
      // the authorization runs again against the CANDIDATE's own edits (the
      // ones the pinned commit actually contains), not against whatever edits
      // the retry happened to supply.
      const snapshot = this.#revisions.find((candidate) => candidate.commit === recorded);
      const candidateEdits = snapshot?.edits ?? (await this.#repository.editsOf(recorded));
      for (const edit of candidateEdits) {
        if (!this.#options.authorize(edit.documentId)) {
          throw new MemoryError("unavailable", `the document is not available: ${edit.documentId}`);
        }
      }
      return this.#publishAndMirror(change);
    }

    if (change.edits.length === 0) {
      throw new MemoryError("invalid_change", "an empty change is rejected");
    }
    const current = this.#revisions[this.#revisions.length - 1];
    // `docs/memory.md` §Transactional writes: "Conflicting revisions return a
    // conflict without automatic overwrite or merge." The repository is the one
    // that decides this, against the published ref, and it runs after
    // authorization so a refused caller does not learn from a conflict that the
    // revision moved. The store's contribution is to pass the caller's own
    // expectation through rather than substituting its current value, which would
    // make every stale request look current.
    const candidate = new Map(current?.documents ?? []);

    for (const edit of change.edits) {
      if (edit.markdown !== undefined && edit.delete === true) {
        throw new MemoryError("invalid_change", "an edit cannot both replace and delete");
      }
      if (edit.markdown === undefined && edit.delete !== true) {
        throw new MemoryError(
          "invalid_change",
          `an edit must replace or delete; a missing body would silently empty the document: ${edit.documentId}`,
        );
      }
      const existing = candidate.get(edit.documentId);
      if (edit.expectedContentRef !== undefined && existing?.contentRef !== edit.expectedContentRef) {
        throw new MemoryError("conflict", `expected content ${edit.expectedContentRef} does not match ${edit.documentId}`);
      }
      if (edit.expectedContentRef === undefined && existing !== undefined) {
        throw new MemoryError(
          "invalid_change",
          `a missing expected content is valid only for creating an absent document: ${edit.documentId}`,
        );
      }
      if (!this.#options.authorize(edit.documentId)) {
        throw new MemoryError("unavailable", `the document is not available: ${edit.documentId}`);
      }

      if (edit.delete === true) {
        candidate.delete(edit.documentId);
        continue;
      }
      const markdown = edit.markdown!;
      const policyRef = edit.policyRef ?? existing?.policyRef;
      candidate.set(edit.documentId, {
        markdown,
        contentRef: contentRefOf(markdown),
        ...(policyRef === undefined ? {} : { policyRef }),
      });
    }

    // The trailer must describe the revision, not the edits: a document that keeps
    // its policy through an edit that names no policy still has one, and hydration
    // reads a commit's trailer as that revision's policy set. Carrying only the
    // edits' own values would drop the inherited policy and let a restart treat a
    // restricted document as ordinary shared Memory.
    const policies = new Map<string, string>();
    for (const [documentId, document] of candidate) {
      if (document.policyRef !== undefined) policies.set(documentId, document.policyRef);
    }
    return this.#publishAndMirror(change, policies);
  }

  /**
   * Runs the repository's transaction and mirrors the commit it produced.
   *
   * A retry lands on the snapshot the request already produced, whether that
   * snapshot was hydrated or is being mirrored now; the repository's own
   * idempotency guarantees it is the same commit either way.
   */
  async #publishAndMirror(change: MemoryChange, policies?: Map<string, string>): Promise<MemoryRevision> {
    const result = await this.#repository.change(
      {
        requestId: change.requestId,
        // The caller's own expectation, not this store's idea of where the
        // repository is. They agree today, because `#published` tracks the
        // published ref on every mirror — but passing the caller's value keeps the
        // conflict decision with the repository, which is the one that reads the
        // ref and the one `docs/memory.md` §Transactional writes makes responsible
        // for it. The initial revision and "unpublished" name the same state, and
        // the repository knows only the latter for it.
        expectedRepositoryRevision:
          change.expectedRepositoryRevision === INITIAL_REVISION ? "unpublished" : change.expectedRepositoryRevision,
        edits: change.edits.map((edit) => ({
          documentId: edit.documentId,
          ...(edit.expectedContentRef === undefined ? {} : { expectedContentRef: edit.expectedContentRef }),
          ...(edit.markdown === undefined ? {} : { markdown: edit.markdown }),
          ...(edit.delete === undefined ? {} : { delete: edit.delete }),
        })),
        // The revision's whole policy set, carried beside the edits rather than
        // inside them: an edit that only annotates a policy must not be staged as
        // a write, or it would empty the body it describes.
        ...(policies === undefined ? {} : { policies }),
        rationale: change.rationale,
      },
      () => true,
    );
    const commit = result.repositoryRevision;
    const existing = this.#revisions.find((candidate) => candidate.commit === commit);
    const snapshot =
      existing ??
      (await this.#snapshotOf(
        commit,
        this.#published === commit ? "" : this.#published,
        change.rationale,
        // The commit's own instant, read back from Git rather than taken from
        // this process's clock: the commit identity and its time travel
        // together, and a retry of the same request must not record a second
        // time for it.
        await this.#repository.recordedAtOf(commit),
        // A retry publishes a pinned candidate, whose policies are in its message.
        await this.#repository.policiesOf(commit),
      ));
    if (existing === undefined) {
      this.#revisions.push(snapshot);
      this.#published = commit;
    } else if (this.#published !== commit) {
      // The candidate was pinned by an earlier process and is only now being
      // published; the published ref moves to it here.
      this.#published = commit;
    }
    this.#commitByRequest.set(change.requestId, commit);

    for (const listener of this.#listeners) {
      listener({ kind: "published", commit, repositoryRevision: commit });
    }

    // The returned edit is the candidate's own first edit: a retry that named
    // different documents published the pinned candidate, whose edits are what
    // the revision carries.
    const first = snapshot.edits[0] ?? change.edits[0]!;
    return {
      documentId: first.documentId,
      repositoryRevision: commit,
      contentRef: snapshot.documents.get(first.documentId)?.contentRef ?? "",
    };
  }

  /**
   * Documents changed between two published revisions.
   *
   * An unknown revision is an error: treating it as "nothing changed" would let
   * a subscriber advance past changes it never received.
   */
  changedBetween(fromRevision: string, toRevision: string): string[] {
    const from = this.#revisions.find((revision) => revision.commit === fromRevision);
    const to = this.#revisions.find((revision) => revision.commit === toRevision);
    if (from === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${fromRevision}`);
    }
    if (to === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${toRevision}`);
    }

    const changed = new Set<string>();
    for (const [documentId, document] of to.documents) {
      const previous = from.documents.get(documentId);
      if (previous === undefined || previous.contentRef !== document.contentRef) {
        changed.add(documentId);
      }
    }
    for (const documentId of from.documents.keys()) {
      if (!to.documents.has(documentId)) changed.add(documentId);
    }
    return [...changed];
  }

  /**
   * The difference between two revisions of one document.
   *
   * `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
   * require access; newly granted access can supply current content without
   * exposing an unauthorized old version." So each side is authorized
   * separately, an unreadable side makes the pair unavailable rather than
   * partially shown, and a request naming more than one document is refused
   * because it is not a diff of either.
   */
  diff(request: {
    documentId: string;
    fromRevision: string;
    toRevision: string;
    authorizeFrom: (documentId: string) => boolean;
    authorizeTo: (documentId: string) => boolean;
    /** A second document named in the request, which no diff can cover. */
    otherDocumentId?: string;
  }): { changed: boolean; unified: string } {
    if (request.otherDocumentId !== undefined) {
      throw new MemoryError(
        "invalid_change",
        `a diff covers one document, not ${request.documentId} and ${request.otherDocumentId}`,
      );
    }
    const from = this.#revisions.find((revision) => revision.commit === request.fromRevision);
    const to = this.#revisions.find((revision) => revision.commit === request.toRevision);
    if (from === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${request.fromRevision}`);
    }
    if (to === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${request.toRevision}`);
    }
    // Both sides require access: a denied side is unavailable, not an empty text
    // that would read as "the document was added here".
    if (!request.authorizeFrom(request.documentId)) {
      throw new MemoryError("unavailable", `the earlier revision of ${request.documentId} is unavailable`);
    }
    if (!request.authorizeTo(request.documentId)) {
      throw new MemoryError("unavailable", `the later revision of ${request.documentId} is unavailable`);
    }

    const before = from.documents.get(request.documentId)?.markdown;
    const after = to.documents.get(request.documentId)?.markdown;
    if (before === undefined && after === undefined) {
      throw new MemoryError("unavailable", `${request.documentId} exists at neither revision`);
    }
    return {
      changed: before !== after,
      unified: unifiedDiffOf(request.documentId, before, after),
    };
  }

  /**
   * The document set at a published revision, for the documents the caller may
   * read.
   *
   * The set carries document bodies, so it is an authorization landing point of
   * its own: a caller that may read one document is not thereby allowed to read
   * every document at that revision. A document the caller may not read is absent
   * rather than redacted.
   */
  documentsAt(
    revision: string,
    authorize: (documentId: string, repositoryRevision?: string) => boolean,
  ): Map<string, DocumentState> {
    const snapshot = this.#revisions.find((candidate) => candidate.commit === revision);
    if (snapshot === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${revision}`);
    }
    // The revision is passed through: `docs/memory.md` §Access Interface has the
    // Identity Gate check "both the historical resource policy and current
    // authorization", and a callback that only receives the document ID cannot do
    // the first of those.
    return new Map([...snapshot.documents].filter(([documentId]) => authorize(documentId, revision)));
  }

  /**
   * Whether a document exists at a revision, without reading any body.
   *
   * A caller that needs only presence — deciding whether a change was a deletion —
   * must not go through `documentsAt`, which carries every body and is an
   * authorization landing point of its own.
   */
  hasDocumentAt(documentId: string, repositoryRevision?: string): boolean {
    const snapshot =
      repositoryRevision === undefined
        ? this.#revisions[this.#revisions.length - 1]
        : this.#revisions.find((candidate) => candidate.commit === repositoryRevision);
    return snapshot?.documents.has(documentId) === true;
  }

  /**
   * A document's own policy at the latest published revision, when it carries one.
   *
   * `docs/memory.md` §Access Interface: an absent `policyRef` means ordinary
   * shared Memory, so this answer distinguishes "no policy of its own" from "a
   * policy named here". The authorization callback receives the document ID, but
   * only the store can say which policy that document names.
   */
  policyOf(documentId: string, repositoryRevision?: string): string | undefined {
    // `docs/memory.md` §Access Interface: "Identity Gate checks both the historical
    // resource policy and current authorization." A document's policy can change
    // between revisions, so a read at an older revision must be evaluated against
    // that revision's policy — asking the latest one would check the wrong
    // document and could refuse content that revision allowed, or allow it under a
    // policy that never governed it.
    const snapshot =
      repositoryRevision === undefined
        ? this.#revisions[this.#revisions.length - 1]
        : this.#revisions.find((candidate) => candidate.commit === repositoryRevision);
    return snapshot?.documents.get(documentId)?.policyRef;
  }

  /** Reports whether the current authorization permits reading a document. */
  isReadable(documentId: string, repositoryRevision?: string): boolean {
    return this.#options.authorize(documentId, repositoryRevision);
  }
}
