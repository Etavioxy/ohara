/**
 * Splitting a row's text where it matched, so the renderer can mark the runs.
 *
 * `docs/app-workspace.md` §Workspace sidebar fixes the unit a mark is expressed in: `start` and `end`
 * are "offsets in UTF-16 code units into the string the row shows for that field, so a renderer marks
 * it with the string's own indexing and never slices bytes".
 *
 * The derivation produced those spans and already expanded them to whole graphemes, so this function
 * only cuts: it never re-decides where a match is, and it never trims or re-normalises the text —
 * doing either would move the marks off the characters they were computed for.
 */

/** One run of a row's text: the characters, and whether they matched. */
export interface MarkedRun {
  text: string;
  marked: boolean;
}

/**
 * The runs of `text`, in order, with the matched ones marked.
 *
 * A span outside the text is dropped rather than clamped: it would mean the derivation and the text
 * disagreed, and a clamped span would silently mark the wrong characters instead of showing nothing.
 */
export function splitMarks(
  text: string,
  marks: readonly { start: number; end: number }[],
): MarkedRun[] {
  if (marks.length === 0) return text.length === 0 ? [] : [{ text, marked: false }];
  const ordered = [...marks]
    .filter((mark) => mark.start >= 0 && mark.end <= text.length && mark.start < mark.end)
    .sort((left, right) => left.start - right.start);
  if (ordered.length === 0) return text.length === 0 ? [] : [{ text, marked: false }];

  const runs: MarkedRun[] = [];
  // The offset the next run starts at. Named for what it is rather than for what it resembles: a
  // paging position and a cut in a string are different things, and `layer-separation.test.ts` keeps
  // paging out of the render layer.
  let position = 0;
  for (const mark of ordered) {
    // Overlapping spans cannot both be rendered as their own run: the derivation merges touching
    // matches, so an overlap here means the earlier one already covered this start.
    if (mark.start < position) continue;
    if (mark.start > position) runs.push({ text: text.slice(position, mark.start), marked: false });
    runs.push({ text: text.slice(mark.start, mark.end), marked: true });
    position = mark.end;
  }
  if (position < text.length) runs.push({ text: text.slice(position), marked: false });
  return runs;
}
