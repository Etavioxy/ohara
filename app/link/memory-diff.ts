/**
 * Memory revision comparison.
 *
 * `docs/views/memory-workspace.md` §Revisions and diff: "The diff is computed between two
 * published revisions of the same document. It shows added, removed and unchanged lines with
 * their positions in each revision. A diff between revisions of different documents is rejected
 * rather than rendered as a whole-document replacement." And: "Comparing a readable revision
 * against an unreadable one reports the comparison as unavailable."
 *
 * The rejection rule is why this module exists rather than a generic line diff: two documents in
 * one comparison would render as a whole-document replacement, which is a statement about a
 * change that never happened.
 */

/** One line of the comparison, addressed in both revisions. */
export type DiffLine =
  | { kind: "unchanged"; text: string; before: number; after: number }
  | { kind: "added"; text: string; after: number }
  | { kind: "removed"; text: string; before: number };

/**
 * The largest pair of bodies this comparison will attempt.
 *
 * The diff is quadratic in lines, so the table for two 5,000-line bodies is 25 million cells. That
 * is not a document a reader compares by eye, and allocating it on the main thread would freeze the
 * page rather than show anything. The bound is a product rather than a per-side limit because it is
 * the table that costs, so 2,000 lines against 20 is cheap and 4,000 against 3,000 is not.
 */
export const MAX_COMPARISON_CELLS = 4_000_000;

/** The pairing that was refused before any text was compared. */
export interface ComparisonRefusal {
  reason: "different_documents" | "same_revision" | "unreadable" | "too_large";
  detail: string;
}

export interface Comparison {
  base: { documentId: string; revision: string };
  target: { documentId: string; revision: string };
  lines: DiffLine[];
}

/** One side of a comparison, as the caller read it. */
export interface ComparisonSide {
  documentId: string;
  revision: string;
  /** The body, or absent when it could not be read. */
  markdown?: string;
}

/**
 * Compares two published revisions of one document.
 *
 * Returns a refusal rather than a comparison when the pairing is not the one the contract
 * describes: a different document, the same revision compared with itself, or a side that could
 * not be read. Each is a different answer to the reader — "these are different documents" is not
 * "there is nothing to compare" — so they are not collapsed into one.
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
  const before = splitLines(base.markdown);
  const after = splitLines(target.markdown);
  if (before.length * after.length > MAX_COMPARISON_CELLS) {
    // Refused rather than truncated: a partial diff would show differences that are real but hide
    // the ones past the cut, which reads as "these are all the changes".
    return {
      reason: "too_large",
      detail: `These revisions are too large to compare here (${before.length} and ${after.length} lines).`,
    };
  }
  return {
    base: { documentId: base.documentId, revision: base.revision },
    target: { documentId: target.documentId, revision: target.revision },
    lines: lineDiff(before, after),
  };
}

/**
 * Splits a body into the lines the comparison addresses.
 *
 * `\r\n` and `\r` are one break each: a document written on another platform should not read as
 * a whole-file change on the first comparison.
 */
function splitLines(text: string): string[] {
  // A trailing newline is a terminator, not an empty final line; keeping it would report a
  // phantom addition on every revision that ends with one.
  const lines = text.split(/\r\n?|\n/);
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

/**
 * A longest-common-subsequence line diff.
 *
 * Quadratic in the number of lines, which is why the caller bounds the body it asks for: a
 * Memory document is prose, not a generated log, and the contract's comparison is between a
 * document's own revisions rather than between arbitrary files.
 */
function lineDiff(before: string[], after: string[]): DiffLine[] {
  const rows = before.length;
  const columns = after.length;
  // `lengths[i][j]` is the LCS length of the suffixes starting at `i` and `j`.
  const lengths: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(columns + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      lengths[i]![j] = before[i] === after[j]
        ? lengths[i + 1]![j + 1]! + 1
        : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (before[i] === after[j]) {
      lines.push({ kind: "unchanged", text: before[i]!, before: i + 1, after: j + 1 });
      i += 1;
      j += 1;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) {
      // A removal and an addition are distinct entries rather than one replaced line: the contract
      // names added, removed and unchanged, and a replacement would have to claim which side moved.
      lines.push({ kind: "removed", text: before[i]!, before: i + 1 });
      i += 1;
    } else {
      lines.push({ kind: "added", text: after[j]!, after: j + 1 });
      j += 1;
    }
  }
  while (i < rows) {
    lines.push({ kind: "removed", text: before[i]!, before: i + 1 });
    i += 1;
  }
  while (j < columns) {
    lines.push({ kind: "added", text: after[j]!, after: j + 1 });
    j += 1;
  }
  return lines;
}

/** Whether a result is a refusal rather than a comparison. */
export function isRefusal(result: Comparison | ComparisonRefusal): result is ComparisonRefusal {
  return "reason" in result;
}
