import { describe, expect, it } from "vitest";
import { matchSpans } from "../../../app/link/session-match.js";
import { splitMarks } from "../../../app/render/marks.js";

/**
 * `docs/app-experience.md` §Find a session: "Matches are marked inside the text the row already
 * shows, under the same normalisation global search uses; each mark expands to whole original
 * graphemes rather than slicing bytes." `docs/app-workspace.md` §Workspace sidebar fixes the
 * offsets as UTF-16 code units into the string the row shows.
 */
describe("matchSpans", () => {
  it("marks the text a query matched, in the string's own offsets", () => {
    expect(matchSpans("Refactor the parser", "parser")).toEqual([{ start: 13, end: 19 }]);
  });

  it("marks every occurrence, not only the first", () => {
    // A row marked only where the query first landed would show a match and hide the others on the
    // same row.
    expect(matchSpans("run the run", "run")).toEqual([{ start: 0, end: 3 }, { start: 8, end: 11 }]);
  });

  it("ignores case, as global search does", () => {
    expect(matchSpans("Refactor the PARSER", "parser")).toEqual([{ start: 13, end: 19 }]);
  });

  it("matches a decomposed character against the composed one the row stores", () => {
    // NFKC composes `e` plus a combining acute into `é`. A comparison done on raw text would find
    // nothing here, and the reader would see a row listed with no visible reason for matching.
    expect(matchSpans("café résumé", "cafe\u0301")).toEqual([{ start: 0, end: 4 }]);
  });

  it("expands a match inside an NFKC expansion to the whole original grapheme", () => {
    // NFKC turns `ﬃ` into `ffi`. A mark computed on the normalized text alone would cover offsets
    // that do not exist in the original string.
    const spans = matchSpans("e\ufb03cient", "ffi");
    expect(spans).toEqual([{ start: 1, end: 2 }]);
  });

  it("marks whole graphemes when the query lands inside one", () => {
    // `👨‍👩‍👧` is one grapheme made of several code points. Marking half of it renders a broken
    // emoji, and its UTF-16 length is not its grapheme count.
    const text = "family 👨‍👩‍👧 album";
    const spans = matchSpans(text, "👨‍👩‍👧");

    expect(spans).toHaveLength(1);
    // The span slices the original string to exactly the family grapheme.
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe("👨‍👩‍👧");
  });

  it("returns no span for an empty query, and none for no match", () => {
    expect(matchSpans("anything", "")).toEqual([]);
    expect(matchSpans("anything", "missing")).toEqual([]);
  });

  it("searches for what the reader typed, including a leading space", () => {
    // Trimming the query would silently search for a different phrase than the one entered.
    expect(matchSpans("one two", " two")).toEqual([{ start: 3, end: 7 }]);
  });

  it("merges touching matches into one span", () => {
    // Two touching spans make the renderer wrap the same run twice, which shows as a seam.
    expect(matchSpans("aaaa", "aa")).toEqual([{ start: 0, end: 4 }]);
  });
});

describe("splitMarks", () => {
  it("cuts the text into the runs the renderer marks", () => {
    // `docs/app-workspace.md` §Workspace sidebar: a span is "offsets in UTF-16 code units into the
    // string the row shows for that field, so a renderer marks it with the string's own indexing".
    expect(splitMarks("Refactor the parser", [{ start: 13, end: 19 }])).toEqual([
      { text: "Refactor the ", marked: false },
      { text: "parser", marked: true },
    ]);
  });

  it("keeps the text exactly as the row shows it", () => {
    // The runs put together are the original string: a split that trimmed or re-normalised would
    // move the marks off the characters they were computed for.
    const text = "  Café au lait 👨‍👩‍👧 ";
    const runs = splitMarks(text, matchSpans(text, "café"));

    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.find((run) => run.marked)?.text).toBe("Café");
  });

  it("does not cut inside a grapheme, because the span never does", () => {
    const text = "family 👨‍👩‍👧 album";
    const runs = splitMarks(text, matchSpans(text, "👨‍👩‍👧"));

    expect(runs.map((run) => run.text).join("")).toBe(text);
    expect(runs.find((run) => run.marked)?.text).toBe("👨‍👩‍👧");
  });

  it("returns the whole text unmarked when nothing matched", () => {
    expect(splitMarks("anything", [])).toEqual([{ text: "anything", marked: false }]);
    expect(splitMarks("anything", [{ start: 50, end: 60 }])).toEqual([{ text: "anything", marked: false }]);
    expect(splitMarks("", [])).toEqual([]);
  });

  it("marks nothing twice when spans overlap", () => {
    // The derivation merges touching matches, so an overlap means the earlier span already covered
    // this start; rendering it twice would wrap the same text twice.
    const runs = splitMarks("abcdef", [{ start: 0, end: 3 }, { start: 1, end: 5 }]);

    expect(runs.map((run) => run.text).join("")).toBe("abcdef");
    expect(runs.filter((run) => run.marked).map((run) => run.text)).toEqual(["abc"]);
  });
});
