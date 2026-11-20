import { describe, expect, it } from "vitest";
import { compareRevisions, isRefusal } from "../../../app/link/memory-diff.js";

/**
 * `docs/views/memory-workspace.md` §Revisions and diff:
 * - "The diff is computed between two published revisions of the same document."
 * - "A diff between revisions of different documents is rejected rather than rendered as a
 *   whole-document replacement."
 * - "Comparing a readable revision against an unreadable one reports the comparison as
 *   unavailable."
 *
 * The refusals are what a comparison can get wrong by being helpful: showing two documents'
 * bodies as one replacement claims a change nobody made, so they are checked here.
 */
const side = (documentId: string, revision: string, markdown?: string) =>
  ({ documentId, revision, ...(markdown === undefined ? {} : { markdown }) });

describe("memory revision comparison", () => {
  it("marks unchanged, added and removed lines with their position in each revision", () => {
    const result = compareRevisions(
      side("doc-1", "r1", "one\ntwo\nthree"),
      side("doc-1", "r2", "one\nthree\nfour"),
    );

    expect(isRefusal(result)).toBe(false);
    if (isRefusal(result)) return;
    expect(result.lines).toEqual([
      { kind: "unchanged", text: "one", before: 1, after: 1 },
      { kind: "removed", text: "two", before: 2 },
      { kind: "unchanged", text: "three", before: 3, after: 2 },
      { kind: "added", text: "four", after: 3 },
    ]);
  });

  it("refuses a comparison across two documents instead of rendering a whole-document replacement", () => {
    const result = compareRevisions(side("doc-1", "r1", "one"), side("doc-2", "r1", "two"));

    expect(result).toMatchObject({ reason: "different_documents" });
  });

  it("refuses a revision compared with itself", () => {
    // Two identical bodies would otherwise render as a comparison that found nothing, which reads
    // as a document that did not change rather than as one selection that names the same revision.
    expect(compareRevisions(side("doc-1", "r1", "one"), side("doc-1", "r1", "one")))
      .toMatchObject({ reason: "same_revision" });
  });

  it("reports a comparison with an unreadable side as unavailable", () => {
    expect(compareRevisions(side("doc-1", "r1", "one"), side("doc-1", "r2")))
      .toMatchObject({ reason: "unreadable" });
  });

  it("treats a trailing newline as a terminator rather than a phantom added line", () => {
    const result = compareRevisions(side("doc-1", "r1", "one\n"), side("doc-1", "r2", "one"));

    expect(result).toMatchObject({ lines: [{ kind: "unchanged", text: "one", before: 1, after: 1 }] });
  });

  it("reads a carriage return as one line break, so another platform is not a whole-file change", () => {
    const result = compareRevisions(side("doc-1", "r1", "one\r\ntwo"), side("doc-1", "r2", "one\ntwo"));

    expect(result).toMatchObject({
      lines: [
        { kind: "unchanged", text: "one", before: 1, after: 1 },
        { kind: "unchanged", text: "two", before: 2, after: 2 },
      ],
    });
  });
});

it("refuses a pair too large to compare instead of freezing the page", () => {
  /**
   * The diff is quadratic in lines, so a table for two long documents would be tens of millions of
   * cells allocated on the main thread. Refusing is not the same as truncating: a partial diff shows
   * differences that are real but hides the ones past the cut, which reads as "these are all the
   * changes".
   */
  const long = Array.from({ length: 3_000 }, (_, index) => `line ${index}`).join("\n");

  expect(compareRevisions(side("doc-1", "r1", long), side("doc-1", "r2", long))).toMatchObject({ reason: "too_large" });
  // A lopsided pair is cheap even when one side is long: it is the table that costs.
  expect(isRefusal(compareRevisions(side("doc-1", "r1", long), side("doc-1", "r2", "one")))).toBe(false);
});
