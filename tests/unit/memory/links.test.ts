import { describe, expect, it } from "vitest";
import { memoryLinksOf } from "../../../src/memory/links.js";

/**
 * `docs/memory.md` §Documents and links: "Markdown links whose URL has scheme
 * `ohara`, host `memory_revision` and a document UUID path create Memory Links.
 * An optional `revision` query pins a historical revision; otherwise navigation
 * resolves the current publication. The fragment selects an anchor. Markdown
 * parsing uses remark-parse rather than regex extraction."
 */

describe("memoryLinksOf", () => {
  it("extracts a link to a memory revision", () => {
    expect(memoryLinksOf("[the visa route](ohara://memory_revision/doc-1)")).toEqual([
      { documentId: "doc-1" },
    ]);
  });

  it("extracts a pinned revision and a fragment", () => {
    expect(
      memoryLinksOf("[an older note](ohara://memory_revision/doc-2?revision=abc123#section)"),
    ).toEqual([{ documentId: "doc-2", revision: "abc123", fragment: "section" }]);
  });

  it("ignores links that are not memory revisions", () => {
    expect(
      memoryLinksOf(
        "[a site](https://example.test) and [another kind](ohara://probe/doc-3) and [a bare host](ohara://memory_revision/)",
      ),
    ).toEqual([]);
  });

  it("returns no links for a document without any", () => {
    expect(memoryLinksOf("# Doc one\n\nplain text only")).toEqual([]);
  });
});
