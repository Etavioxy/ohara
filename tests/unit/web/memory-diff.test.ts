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
 * This module decides which pairings are legal and carries the bodies onward; the diff itself is
 * drawn by `@codemirror/merge` inside the shared editor, per `app/spec.md:96`. So what is checked
 * here is the refusals and that the bodies arrive unmodified — not diff arithmetic, which would be
 * re-testing the editor's own engine.
 */
const side = (documentId: string, revision: string, markdown?: string) =>
  ({ documentId, revision, ...(markdown === undefined ? {} : { markdown }) });

describe("memory revision comparison", () => {
  it("accepts two revisions of one document and carries both bodies to the editor", () => {
    const result = compareRevisions(side("doc-1", "r1", "one\ntwo"), side("doc-1", "r2", "one\nthree"));

    expect(isRefusal(result)).toBe(false);
    if (isRefusal(result)) return;
    // The bodies are handed over unmodified: normalising them here would be the second text engine
    // the spec forbids, and the editor's merge extension compares the document model itself.
    expect(result.base).toEqual({ documentId: "doc-1", revision: "r1", text: "one\ntwo" });
    expect(result.target).toEqual({ documentId: "doc-1", revision: "r2", text: "one\nthree" });
  });

  it("refuses a comparison across two documents instead of rendering a whole-document replacement", () => {
    const result = compareRevisions(side("doc-1", "r1", "one"), side("doc-2", "r1", "two"));

    expect(result).toMatchObject({ reason: "different_documents" });
  });

  it("refuses a revision compared with itself", () => {
    // Two identical bodies would otherwise render as a comparison that found nothing, which reads
    // as a document that did not change rather than as one selection naming the same revision.
    expect(compareRevisions(side("doc-1", "r1", "one"), side("doc-1", "r1", "one")))
      .toMatchObject({ reason: "same_revision" });
  });

  it("reports a comparison with an unreadable side as unavailable", () => {
    expect(compareRevisions(side("doc-1", "r1", "one"), side("doc-1", "r2")))
      .toMatchObject({ reason: "unreadable" });
  });
});
