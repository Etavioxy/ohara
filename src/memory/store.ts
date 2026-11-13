/**
 * Owns Markdown Memory and its change history.
 *
 * Reads resolve a document at a requested published revision or at the latest
 * published revision. Identity Gate checks both the historical resource policy
 * and current authorization, so referring to an old revision cannot restore
 * revoked access.
 *
 * One accepted modification transaction produces one independent commit
 * containing that transaction's edits and rationale. The candidate is invisible
 * to readers until publication, and the current published revision is resolved
 * from the published ref rather than a database pointer.
 */

import { createHash, randomUUID } from "node:crypto";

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
  edits: MemoryEdit[];
}

export interface MemoryStoreOptions {
  repositoryDirectory: string;
  /** Current authorization for a document; denial and unavailability look alike. */
  authorize(documentId: string, repositoryRevision?: string): boolean;
}

export type MemoryEvent = { kind: "published"; commit: string; repositoryRevision: string };

export class MemoryError extends Error {
  readonly code: "conflict" | "invalid_change" | "unavailable" | "unknown_revision";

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
  edits: MemoryEdit[];
  documents: Map<string, DocumentState>;
}

/** The revision before any change; a named constant so callers do not spell it. */
export const INITIAL_REVISION = "0";

export class MemoryStore {
  readonly #options: MemoryStoreOptions;
  readonly #revisions: RevisionSnapshot[] = [];
  readonly #commitByRequest = new Map<string, string>();
  readonly #listeners = new Set<(event: MemoryEvent) => void>();
  #published = INITIAL_REVISION;

  constructor(options: MemoryStoreOptions) {
    this.#options = options;
    this.#revisions.push({
      commit: INITIAL_REVISION,
      parent: "",
      rationale: "initial",
      edits: [],
      documents: new Map(),
    });
  }

  /** The current published revision, resolved from the published ref. */
  currentRevision(): string {
    return this.#published;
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
   * Order: authorize and compare revisions, build the candidate, create an
   * independent commit, pin the candidate, then advance the published ref.
   */
  async change(change: MemoryChange): Promise<MemoryRevision> {
    const recordedCommit = this.#commitByRequest.get(change.requestId);
    if (recordedCommit !== undefined) {
      const snapshot = this.#revisions.find((candidate) => candidate.commit === recordedCommit)!;
      const firstEdit = snapshot.edits[0];
      return {
        documentId: firstEdit?.documentId ?? "",
        repositoryRevision: recordedCommit,
        contentRef: firstEdit === undefined ? "" : (snapshot.documents.get(firstEdit.documentId)?.contentRef ?? ""),
      };
    }

    if (change.edits.length === 0) {
      throw new MemoryError("invalid_change", "an empty change is rejected");
    }
    if (change.expectedRepositoryRevision !== this.#published) {
      throw new MemoryError(
        "conflict",
        `expected repository revision ${change.expectedRepositoryRevision} but the published revision is ${this.#published}`,
      );
    }

    const current = this.#revisions[this.#revisions.length - 1]!;
    const candidate = new Map(current.documents);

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
      candidate.set(edit.documentId, {
        markdown,
        contentRef: createHash("sha256").update(markdown).digest("hex"),
        ...(existing?.policyRef === undefined ? {} : { policyRef: existing.policyRef }),
      });
    }

    const commit = randomUUID();
    const snapshot: RevisionSnapshot = {
      commit,
      parent: this.#published,
      rationale: change.rationale,
      edits: change.edits.map((edit) => ({ ...edit })),
      documents: candidate,
    };

    // The candidate is invisible to readers until publication.
    this.#revisions.push(snapshot);
    this.#published = commit;
    this.#commitByRequest.set(change.requestId, commit);

    for (const listener of this.#listeners) {
      listener({ kind: "published", commit, repositoryRevision: commit });
    }

    const first = change.edits[0]!;
    return {
      documentId: first.documentId,
      repositoryRevision: commit,
      contentRef: candidate.get(first.documentId)?.contentRef ?? "",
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
   * The document set at a published revision, for the documents the caller may
   * read.
   *
   * The set carries document bodies, so it is an authorization landing point of
   * its own: a caller that may read one document is not thereby allowed to read
   * every document at that revision. A document the caller may not read is absent
   * rather than redacted.
   */
  documentsAt(revision: string, authorize: (documentId: string) => boolean): Map<string, DocumentState> {
    const snapshot = this.#revisions.find((candidate) => candidate.commit === revision);
    if (snapshot === undefined) {
      throw new MemoryError("unknown_revision", `unknown memory revision: ${revision}`);
    }
    return new Map([...snapshot.documents].filter(([documentId]) => authorize(documentId)));
  }

  /** Reports whether the current authorization permits reading a document. */
  isReadable(documentId: string): boolean {
    return this.#options.authorize(documentId);
  }
}
