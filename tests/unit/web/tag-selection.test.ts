import { describe, expect, it } from "vitest";
import {
  DEFAULT_TAG_LENGTH_BOUND, deselectTag, filterTagCandidates, isAcceptableTag, matchesTagSelection,
  normalizeTag, offeredNewTag, selectTag, setTagMode, type TagCandidate,
} from "../../../app/link/tag-selection.js";

/**
 * `docs/probe-retrieval.md` §Probe Tags: "Normalization runs before comparison and storage:
 * NFKC, trim, collapse internal whitespace runs to one space, then lowercase. Empty tags and
 * tags exceeding the configured length bound are rejected rather than truncated."
 *
 * `docs/views/probe-workspace.md` §Creating a key: "an input that differs from an existing
 * key only in case or whitespace normalizes to the existing key rather than creating a
 * second one."
 *
 * Collapsing those variants is the rule a reader can see go wrong — two filter entries for
 * one tag — so it is checked here rather than per component.
 */
const candidate = (key: string, count: number, lastUsedAt = "2026-01-02T00:00:00Z"): TagCandidate =>
  ({ key, count, lastUsedAt });

describe("tag selection", () => {
  it("normalizes case, whitespace and compatibility forms to one key", () => {
    expect(normalizeTag("  Refactor   the Parser ")).toBe("refactor the parser");
    expect(normalizeTag("ＲＥＦＡＣＴＯＲ")).toBe("refactor");
    expect(normalizeTag("   ")).toBeUndefined();
  });

  it("rejects a tag over the bound instead of truncating it", () => {
    const long = "x".repeat(DEFAULT_TAG_LENGTH_BOUND + 1);

    expect(isAcceptableTag(long)).toBe(false);
    expect(isAcceptableTag("x".repeat(DEFAULT_TAG_LENGTH_BOUND))).toBe(true);
    // A configured bound is the deployment's, not this module's default.
    expect(isAcceptableTag("toolong", 4)).toBe(false);
  });

  it("orders candidates by count then recency, and puts prefix matches first", () => {
    const candidates = [
      candidate("parser basics", 2),
      candidate("parser", 5),
      candidate("rewrite the parser", 9),
    ];

    // No query: count descending, so the corpus's most used key leads.
    expect(filterTagCandidates(candidates, "").map((row) => row.key))
      .toEqual(["rewrite the parser", "parser", "parser basics"]);
    // A query puts prefix matches ahead of substring matches even when the latter is used more.
    expect(filterTagCandidates(candidates, "par").map((row) => row.key))
      .toEqual(["parser", "parser basics", "rewrite the parser"]);
  });

  it("offers a new key only for an unmatched query, and never a variant of an existing one", () => {
    const candidates = [candidate("parser", 3)];

    expect(offeredNewTag(candidates, "grammar", { allowCreation: true })).toBe("grammar");
    // The same key in different case or spacing is the existing key, not a second one.
    expect(offeredNewTag(candidates, "  PARSER ", { allowCreation: true })).toBeUndefined();
    // A surface that must not introduce vocabulary offers nothing.
    expect(offeredNewTag(candidates, "grammar", { allowCreation: false })).toBeUndefined();
    expect(offeredNewTag(candidates, "   ", { allowCreation: true })).toBeUndefined();
  });

  it("keeps a selection unique and applies the mode to the committed set", () => {
    const first = selectTag({ keys: [], mode: "all" }, "Parser");
    const duplicate = selectTag(first, "parser");

    expect(duplicate).toBe(first);
    expect(selectTag(first, "grammar").keys).toEqual(["parser", "grammar"]);
    expect(deselectTag(first, "PARSER").keys).toEqual([]);
    expect(setTagMode(first, "any").mode).toBe("any");
  });

  it("matches revisions by the declared mode without treating an empty selection as a filter", () => {
    const tags = ["parser", "Rewrite"];

    expect(matchesTagSelection({ keys: [], mode: "all" }, tags)).toBe(true);
    expect(matchesTagSelection({ keys: ["parser", "rewrite"], mode: "all" }, tags)).toBe(true);
    expect(matchesTagSelection({ keys: ["parser", "grammar"], mode: "all" }, tags)).toBe(false);
    expect(matchesTagSelection({ keys: ["parser", "grammar"], mode: "any" }, tags)).toBe(true);
    expect(matchesTagSelection({ keys: ["grammar"], mode: "any" }, tags)).toBe(false);
  });
});
