/**
 * Picking one value out of a list, in a terminal.
 *
 * `docs/product-experience/cli/onboarding.md` gives the provider and model steps as `(input …)` over a
 * `(list …)` of candidates read from the catalog, with `(on :select …)` advancing. That is a filterable
 * chooser, and a `readline` question is not one: it can only take a value typed from memory, which is
 * the thing a person who has just installed O'Hara does not have.
 *
 * Three decisions are worth stating because each has a cheaper wrong version:
 *
 * - **Enter on a query that matches nothing resolves the query, not an arbitrary candidate.** A model
 *   list is long and a dated snapshot is often not in view; a chooser that could only return a listed
 *   entry would make a name the provider serves unreachable through the very step that selects it. The
 *   caller decides whether the typed text is acceptable — the onboarding flow refuses what the catalog
 *   does not serve and names the nearest entry.
 * - **Filtering ranks exact, then prefix, then substring.** A substring match alone puts `qwen-token-plan`
 *   above `qwen` for the query `qwen`, and the first row is the one a hurried reader takes.
 * - **Redrawing moves the cursor rather than reprinting the screen.** Reprinting a growing list pushes
 *   the question off the top of the terminal, and the reader loses what they are answering.
 *
 * The driver is as narrow as `readHiddenLine`: a fake terminal supplies two objects, which is what lets
 * the checks drive keys without a pty.
 */

/** The part of a terminal this read uses. Narrow on purpose: a test supplies two objects. */
export interface ChoiceTerminal {
  input: {
    /** A raw-mode read has no meaning without a terminal to put in raw mode. */
    isTTY: boolean;
    setRawMode?(mode: boolean): void;
    on(event: "data", listener: (chunk: Buffer) => void): void;
    off(event: "data", listener: (chunk: Buffer) => void): void;
    resume?(): void;
    pause?(): void;
  };
  output: { write(chunk: string): void };
}

/** One row: the value, what it is called, and the one line that helps choose it. */
export interface ChoiceCandidate {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

/** Either a listed entry, or the text typed at a list that had no match for it. */
export type ChoiceOutcome =
  | { kind: "chosen"; candidate: ChoiceCandidate }
  | { kind: "typed"; text: string };

/** The user abandoned the choice; the caller reports it rather than treating it as a default. */
export class ChoiceCancelled extends Error {
  constructor() {
    super("choice cancelled");
    this.name = "ChoiceCancelled";
  }
}

/** The stream is not a terminal, so there is no list to move through. */
export class ChoiceNeedsTerminal extends Error {
  constructor() {
    super("choice needs a terminal");
    this.name = "ChoiceNeedsTerminal";
  }
}

/**
 * The candidates for a query, in the order they are shown.
 *
 * Exact first, then names that start with the query, then names that contain it. Within one rank the
 * caller's own order is kept, so the same query gives the same list on every run.
 */
export function filterChoices(candidates: readonly ChoiceCandidate[], query: string): ChoiceCandidate[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...candidates];
  const exact: ChoiceCandidate[] = [];
  const prefix: ChoiceCandidate[] = [];
  const contains: ChoiceCandidate[] = [];
  for (const candidate of candidates) {
    const id = candidate.id.toLowerCase();
    const label = candidate.label.toLowerCase();
    if (id === needle || label === needle) exact.push(candidate);
    else if (id.startsWith(needle) || label.startsWith(needle)) prefix.push(candidate);
    else if (id.includes(needle) || label.includes(needle)) contains.push(candidate);
  }
  return [...exact, ...prefix, ...contains];
}

export interface ReadChoiceOptions {
  /** The question, printed once above the list. */
  prompt: string;
  candidates: readonly ChoiceCandidate[];
  /** How many rows are shown at once. The cursor scrolls the window; the list does not grow. */
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 8;
/**
 * Up to the first line of the previous frame, then back to the left margin.
 *
 * `rows` is how many rows above the cursor the frame's first line is, not how many lines the frame
 * holds. A frame is written as `lines.join("\n")` with no trailing newline, so the cursor rests on the
 * frame's *last* row: a frame of N lines sits N−1 rows above the cursor, and asking for N moves one row
 * too far — the erase then takes whatever was written above the frame.
 *
 * A cursor-up moves rows and leaves the column where the last frame's text ended. Redrawing from there
 * writes the question into the middle of the row and lets the erase reach only what follows that
 * column, so the frame has to return the carriage before it paints.
 */
const toFrameStart = (rows: number): string => `\r${rows > 0 ? `\u001b[${rows}A` : ""}`;
const CLEAR_DOWN = "\u001b[J";
const CURSOR = "❯";
const GUTTER = "  ";

/** One key, after escape sequences have been read as single events. */
type Key =
  | { kind: "enter" }
  | { kind: "cancel" }
  | { kind: "end-of-input" }
  | { kind: "delete" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "character"; value: string };

/**
 * Splits one chunk into keys.
 *
 * An arrow key arrives as three bytes (`ESC [ A`). Treating the `[` and the `A` as characters — which a
 * per-character loop does — puts `[A` into the filter, so the list a reader scrolled with the arrow keys
 * stops matching anything and they are told nothing matches a name they were looking at.
 *
 * A chunk's trailing partial escape is dropped rather than buffered: the terminal sends these whole, and
 * carrying a fragment into the next chunk would need a buffer whose only purpose is to absorb a case
 * that does not occur.
 */
function keysOf(chunk: string): Key[] {
  const keys: Key[] = [];
  for (let index = 0; index < chunk.length; index += 1) {
    const character = chunk[index]!;
    if (character === "\u001b") {
      // A control sequence is `ESC [` plus parameter bytes plus one final byte, and the sequences this
      // driver has no meaning for still have to be consumed whole: skipping a fixed two bytes leaves
      // the tail of `ESC [ 3 ~` to be typed into the filter, so Delete silently replaces the list with
      // the words "nothing matches".
      const next = chunk[index + 1];
      if (next === "[" || next === "O") {
        let end = index + 2;
        // Parameter bytes are `0x30–0x3F`; the final byte that ends the sequence follows them.
        while (end < chunk.length && /[0-9;?<>:=]/.test(chunk[end]!)) end += 1;
        // `ESC O A` is the variant some terminals send for the same arrow key as `ESC [ A`.
        if (chunk[end] === "A") keys.push({ kind: "up" });
        else if (chunk[end] === "B") keys.push({ kind: "down" });
        index = end;
        continue;
      }
      continue;
    }
    if (character === "\r" || character === "\n") keys.push({ kind: "enter" });
    else if (character === "\u0003") keys.push({ kind: "cancel" });
    else if (character === "\u0004") keys.push({ kind: "end-of-input" });
    else if (character === "\u0008" || character === "\u007f") keys.push({ kind: "delete" });
    else if (character < " ") continue;
    else keys.push({ kind: "character", value: character });
  }
  return keys;
}

/**
 * Reads one selection, or the text typed at a list with no match.
 *
 * Resolves with the entry under the cursor when the query matches something, and with the query itself
 * when it does not, which is the case the caller has to judge.
 */
export function readChoice(terminal: ChoiceTerminal, options: ReadChoiceOptions): Promise<ChoiceOutcome> {
  const { input, output } = terminal;
  // A list is a thing to move through, and moving needs a terminal. The caller checks this before it
  // asks, so reaching here without one is a programming error rather than a user-facing state.
  if (!input.isTTY) return Promise.reject(new ChoiceNeedsTerminal());

  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  return new Promise<ChoiceOutcome>((resolve, reject) => {
    const setRawMode = input.setRawMode?.bind(input);
    setRawMode?.(true);

    let query = "";
    let cursor = 0;
    /**
     * How many rows above the cursor the previous frame's first row is.
     *
     * Not the frame's line count: the frame is written without a trailing newline, so the cursor rests
     * on its last row and the first one is `lines.length - 1` rows up.
     */
    let drawn = 0;

    const visible = (): ChoiceCandidate[] => filterChoices(options.candidates, query);

    const frame = (): string[] => {
      const matches = visible();
      // A cursor past the end is a cursor on nothing: after a keystroke narrows the list, the row the
      // cursor pointed at may no longer exist, and Enter would have no answer.
      if (cursor >= matches.length) cursor = Math.max(0, matches.length - 1);
      const width = matches.reduce((widest, candidate) => Math.max(widest, candidate.label.length), 0);
      const lines = [`${options.prompt}  ${query.length > 0 ? query : ""}`];
      // The window follows the cursor. A window fixed at the first page leaves the cursor undrawn as
      // soon as it moves past the last row, so a reader pressing Down sees the highlight disappear and
      // Enter selects a row they cannot see.
      const start = Math.max(0, Math.min(cursor - pageSize + 1, matches.length - pageSize));
      const window = matches.slice(start, start + pageSize);
      if (window.length === 0) lines.push(`${GUTTER}(nothing matches — Enter uses what you typed)`);
      for (const [offset, candidate] of window.entries()) {
        const marker = start + offset === cursor ? CURSOR : " ";
        const label = candidate.label.padEnd(width);
        lines.push(`${marker} ${label}${candidate.detail === undefined ? "" : `  ${candidate.detail}`}`);
      }
      if (matches.length > window.length) {
        lines.push(`${GUTTER}and ${matches.length - window.length} more — type to narrow`);
      }
      return lines;
    };

    const paint = (): void => {
      // Return to the first line the previous frame occupied, then overwrite it and everything below:
      // the new frame may be shorter, and a leftover row from the old one would read as a candidate.
      const lines = frame();
      output.write(`${toFrameStart(drawn)}${CLEAR_DOWN}${lines.join("\n")}`);
      drawn = lines.length - 1;
    };

    const finish = (outcome: ChoiceOutcome | "cancelled"): void => {
      input.off("data", onData);
      setRawMode?.(false);
      input.pause?.();
      // The list is a frame, not the record: the caller writes the chosen value as a line of its own, so
      // the transcript keeps one line per answer rather than the frames it took to pick it.
      output.write(`${toFrameStart(drawn)}${CLEAR_DOWN}`);
      drawn = 0;
      if (outcome === "cancelled") {
        reject(new ChoiceCancelled());
        return;
      }
      resolve(outcome);
    };

    const choose = (): void => {
      const matches = visible();
      const selected = matches[cursor];
      if (selected !== undefined) {
        finish({ kind: "chosen", candidate: selected });
        return;
      }
      // Nothing matched, so the query is the answer. An empty query is an answer to nothing, and
      // carrying on is friendlier than ending a flow the user has not walked away from.
      if (query.trim().length === 0) return;
      finish({ kind: "typed", text: query.trim() });
    };

    const onData = (chunk: Buffer): void => {
      let changed = false;
      for (const key of keysOf(chunk.toString("utf8"))) {
        switch (key.kind) {
          case "enter":
            choose();
            return;
          case "cancel":
            finish("cancelled");
            return;
          case "end-of-input":
            if (query.length === 0) {
              finish("cancelled");
              return;
            }
            choose();
            return;
          case "up":
            cursor = Math.max(0, cursor - 1);
            changed = true;
            break;
          case "down":
            cursor = Math.min(Math.max(0, visible().length - 1), cursor + 1);
            changed = true;
            break;
          case "delete": {
            // By code point, not by code unit: deleting half a character would leave a query the user
            // never typed, and the filter would show candidates for it.
            const shortened = [...query].slice(0, -1).join("");
            if (shortened !== query) {
              query = shortened;
              cursor = 0;
              changed = true;
            }
            break;
          }
          case "character":
            query += key.value;
            cursor = 0;
            changed = true;
            break;
        }
      }
      if (changed) paint();
    };

    paint();
    input.on("data", onData);
    input.resume?.();
  });
}
