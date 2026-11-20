/**
 * Memory revision comparison.
 *
 * `docs/views/memory-workspace.md` §Revisions and diff: "The diff is computed between two
 * published revisions of the same document… A diff between revisions of different documents is
 * rejected rather than rendered as a whole-document replacement." And: "Comparing a readable
 * revision against an unreadable one reports the comparison as unavailable."
 *
 * This module decides **which pairings are legal** and carries the two bodies to the editor. It
 * does not compute the diff: `app/spec.md:96` selects `@codemirror/merge` for comparison "so the
 * diff shares the editor's document model instead of introducing a second text engine", and a
 * hand-written line diff here would be exactly that second engine.
 */

/** One side of a comparison, as the caller read it. */
export interface ComparisonSide {
  documentId: string;
  revision: string;
  /** The body, or absent when it could not be read. */
  markdown?: string;
}

/** The pairing that was refused before either body reached the editor. */
export interface ComparisonRefusal {
  reason: "different_documents" | "same_revision" | "unreadable";
  detail: string;
}

/** An accepted pairing, with the two bodies the editor compares. */
export interface Comparison {
  base: { documentId: string; revision: string; text: string };
  target: { documentId: string; revision: string; text: string };
}

/**
 * Decides whether two revisions may be compared, and returns their bodies if so.
 *
 * Each refusal is a different answer to the reader — "these are different documents" is not "there
 * is nothing to compare" — so they are not collapsed into one. The bodies are returned unmodified:
 * the editor's merge extension compares the document model, and normalizing them here would be the
 * second text engine the spec forbids.
 */
export function compareRevisions(base: ComparisonSide, target: ComparisonSide): Comparison | ComparisonRefusal {
  if (base.documentId !== target.documentId) {
    return { reason: "different_documents", detail: "A comparison is between revisions of one document." };
  }
  if (base.revision === target.revision) {
    return { reason: "same_revision", detail: "These are the same revision, so there is nothing to compare." };
  }
  if (base.markdown === undefined || target.markdown === undefined) {
    return { reason: "unreadable", detail: "One of the two revisions could not be read, so the comparison is unavailable." };
  }
  return {
    base: { documentId: base.documentId, revision: base.revision, text: base.markdown },
    target: { documentId: target.documentId, revision: target.revision, text: target.markdown },
  };
}

/** Whether a result is a refusal rather than a comparison. */
export function isRefusal(result: Comparison | ComparisonRefusal): result is ComparisonRefusal {
  return "reason" in result;
}
