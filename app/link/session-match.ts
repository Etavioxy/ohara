/**
 * Matching a Find-a-session query against the text a row already shows.
 *
 * `docs/app-experience.md` §Find a session: "Matches are marked inside the text the row already
 * shows, under the same normalisation global search uses; each mark expands to whole original
 * graphemes rather than slicing bytes." `docs/app-workspace.md` §Workspace sidebar fixes the unit:
 * a `WorkspaceMatchSpan`'s `start` and `end` are offsets "in UTF-16 code units into the string the
 * row shows for that field, so a renderer marks it with the string's own indexing and never slices
 * bytes".
 *
 * The normalisation is stated once, here, and deliberately the same shape the host's search uses:
 * per grapheme, NFKC then lowercase. Per grapheme rather than per code point, because NFKC can
 * compose several code points into one and decompose one into several; normalising per code point
 * would let the normalized text drift out of alignment with the original, and a span computed from
 * it would mark the wrong characters.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One grapheme of the original, with where its normalized form sits. */
interface Grapheme {
  /** UTF-16 offset of this grapheme in the original string. */
  start: number;
  /** UTF-16 offset just past it. */
  end: number;
  /** The grapheme's normalized form: one or more characters. */
  normalized: string;
}

function graphemesOf(text: string): Grapheme[] {
  const graphemes: Grapheme[] = [];
  for (const segment of segmenter.segment(text)) {
    graphemes.push({
      start: segment.index,
      end: segment.index + segment.segment.length,
      normalized: segment.segment.normalize("NFKC").toLowerCase(),
    });
  }
  return graphemes;
}

/** The whole string's normalized form, and the grapheme boundaries in it. */
function normalizeWithIndex(text: string): { normalized: string; boundaries: { at: number; grapheme: Grapheme }[] } {
  const boundaries: { at: number; grapheme: Grapheme }[] = [];
  let normalized = "";
  for (const grapheme of graphemesOf(text)) {
    boundaries.push({ at: normalized.length, grapheme });
    normalized += grapheme.normalized;
  }
  return { normalized, boundaries };
}

/**
 * The spans a query marks in one field.
 *
 * A span expands to the graphemes it touches, so a mark never cuts a grapheme in half: the reader
 * sees whole characters highlighted even when the match was found inside an NFKC expansion (which
 * turns a ligature into three letters, for instance).
 *
 * An empty query marks nothing. A query of only whitespace is not empty: the contract lets a reader
 * search for a phrase that begins with a space, and trimming it here would silently search for
 * something else.
 */
export function matchSpans(text: string, query: string): { start: number; end: number }[] {
  if (query.length === 0) return [];
  const { normalized: haystack, boundaries } = normalizeWithIndex(text);
  // The query is normalized the same way the haystack is, so a reader who types a composed
  // character finds the decomposed one the row stores.
  const needle = graphemesOf(query).map((grapheme) => grapheme.normalized).join("");
  if (needle.length === 0) return [];

  const spans: { start: number; end: number }[] = [];
  let position = haystack.indexOf(needle);
  while (position >= 0) {
    const span = spanOf(boundaries, position, position + needle.length);
    if (span !== undefined) {
      // Adjacent matches are merged: two marks that touch would render as one run anyway, and two
      // spans for one visible highlight make the renderer wrap the same text twice.
      const previous = spans.at(-1);
      if (previous !== undefined && previous.end >= span.start) previous.end = Math.max(previous.end, span.end);
      else spans.push(span);
    }
    position = haystack.indexOf(needle, position + Math.max(1, needle.length));
  }
  return spans;
}

/** The original UTF-16 range the normalized range covers. */
function spanOf(
  boundaries: readonly { at: number; grapheme: Grapheme }[],
  from: number,
  to: number,
): { start: number; end: number } | undefined {
  let start: number | undefined;
  let end: number | undefined;
  for (const boundary of boundaries) {
    // A grapheme whose normalized expansion straddles the match start still produces the match, so
    // the boundary is taken as soon as its expansion reaches the start.
    if (start === undefined && boundary.at + boundary.grapheme.normalized.length > from) start = boundary.grapheme.start;
    if (boundary.at >= to) break;
    if (start !== undefined) end = boundary.grapheme.end;
  }
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}
