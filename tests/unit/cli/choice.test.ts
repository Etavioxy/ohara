import { describe, expect, it } from "vitest";
import {
  ChoiceCancelled,
  ChoiceNeedsTerminal,
  filterChoices,
  readChoice,
  type ChoiceCandidate,
} from "../../../src/cli/choice.js";

/** A terminal whose input the test types into and whose drawn frames it collects. */
function terminal(): {
  terminal: Parameters<typeof readChoice>[0];
  frames: string[];
  rawModes: boolean[];
  send(text: string): void;
  listening(): number;
} {
  const listeners: ((chunk: Buffer) => void)[] = [];
  const rawModes: boolean[] = [];
  const frames: string[] = [];
  const input = {
    isTTY: true,
    setRawMode(mode: boolean): void {
      rawModes.push(mode);
    },
    on(_event: "data", listener: (chunk: Buffer) => void): void {
      listeners.push(listener);
    },
    off(_event: "data", listener: (chunk: Buffer) => void): void {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    resume(): void {},
    pause(): void {},
  };
  const output = {
    write(chunk: string) {
      frames.push(chunk);
    },
  };
  return {
    terminal: { input, output } as unknown as Parameters<typeof readChoice>[0],
    frames,
    rawModes,
    send(text: string): void {
      for (const listener of [...listeners]) listener(Buffer.from(text, "utf8"));
    },
    listening: () => listeners.length,
  };
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The marker a row carries when the cursor is on it. A literal, not an import of the driver's own. */
const CURSOR_MARK = "❯";

/**
 * What a terminal would show after receiving these writes.
 *
 * An independent source of truth for the frames: `readChoice` emits escape sequences, and asserting on
 * the strings it emitted would restate how it builds them. A terminal does not read them that way — it
 * applies them to a screen — so the screen is what a check can disagree with. Only the three sequences
 * the driver uses are interpreted: cursor up (`ESC[nA`), erase to end of screen (`ESC[J`), and
 * carriage return. Text lands at the cursor's column, which is what makes a cursor-up without a
 * carriage return visible here.
 */
function screenOf(frames: readonly string[]): string[] {
  const lines: string[] = [""];
  let row = 0;
  let column = 0;

  const pad = (row: number, width: number): void => {
    while ((lines[row] ?? "").length < width) lines[row] += " ";
  };

  for (const text of frames) {
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index]!;
      if (character === "\u001b") {
        const rest = text.slice(index + 1);
        const counted = /^\[(\d+)?A/.exec(rest);
        const erase = /^\[J/.exec(rest);
        if (counted !== null) {
          // Cursor up moves rows only. The column is untouched, exactly as a terminal leaves it.
          row = Math.max(0, row - Number(counted[1] ?? 1));
          index += counted[0].length;
          continue;
        }
        if (erase !== null) {
          lines[row] = lines[row]!.slice(0, column);
          lines.length = row + 1;
          index += erase[0].length;
          continue;
        }
        // An escape this emulator does not know: skip to the end of a `ESC[…` sequence.
        const skipped = /^\[[0-9;]*[A-Za-z~]/.exec(rest);
        index += skipped === null ? 0 : skipped[0].length;
        continue;
      }
      if (character === "\n") {
        row += 1;
        column = 0;
        if (lines[row] === undefined) lines[row] = "";
        continue;
      }
      if (character === "\r") {
        column = 0;
        continue;
      }
      pad(row, column);
      lines[row] = lines[row]!.slice(0, column) + character;
      column += 1;
    }
  }
  return lines.map((line) => line.trimEnd());
}

const candidates: ChoiceCandidate[] = [
  { id: "openrouter", label: "OpenRouter", detail: "403 models" },
  { id: "openai", label: "OpenAI", detail: "44 models" },
  { id: "openai-codex", label: "OpenAI Codex", detail: "8 models" },
  { id: "qwen-token-plan", label: "Qwen Token Plan", detail: "12 models" },
  { id: "qwen", label: "Qwen", detail: "9 models" },
];

/**
 * `docs/product-experience/cli/onboarding.md`: the provider and model steps are `(input …)` over a
 * `(list …)` of catalog candidates with `(on :select …)`. The ranking is the part with a cheap wrong
 * version: a plain substring match puts `qwen-token-plan` above `qwen` for the query `qwen`, and the
 * first row is the one a hurried reader takes.
 */
describe("filtering a list of candidates", () => {
  it("ranks an exact name above a name that merely starts with the query", () => {
    expect(filterChoices(candidates, "qwen").map((candidate) => candidate.id))
      .toEqual(["qwen", "qwen-token-plan"]);
  });

  it("ranks a prefix above a substring", () => {
    // `openai` is a prefix of both `openai` and `openai-codex`, and an exact hit outranks them; the
    // point here is that `openrouter` — which only contains `open` — is last rather than interleaved.
    const ranked = filterChoices(candidates, "openai").map((candidate) => candidate.id);
    expect(ranked.slice(0, 2)).toEqual(["openai", "openai-codex"]);
  });

  it("matches on the label as well as the id", () => {
    expect(filterChoices(candidates, "codex").map((candidate) => candidate.id)).toEqual(["openai-codex"]);
  });

  it("keeps the caller's order when the query is empty", () => {
    // The catalog's order is what the presentation arranges; a chooser that re-sorted it would override
    // the decision about which providers to show first.
    expect(filterChoices(candidates, "").map((candidate) => candidate.id))
      .toEqual(candidates.map((candidate) => candidate.id));
  });
});

/**
 * The driver. Its rules are about what reaches the terminal and what leaves it: a frame rather than a
 * transcript, a list that does not scroll the question away, and one answer per question.
 */
describe("reading a choice", () => {
  it("resolves the entry under the cursor", async () => {
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    fake.send("\r");

    expect(await read).toEqual({ kind: "chosen", candidate: candidates[0] });
  });

  it("moves with the arrow keys without putting the escape sequence into the query", async () => {
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    // Down, then Enter. A per-character reader would append `[B` to the query and filter everything out.
    fake.send("\u001b[B");
    fake.send("\r");

    expect(await read).toEqual({ kind: "chosen", candidate: candidates[1] });
    const drawn = fake.frames.join("");
    expect(drawn).not.toContain("[B");
  });

  it("narrows the list as the user types", async () => {
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    for (const character of "codex") {
      fake.send(character);
    }
    fake.send("\r");

    expect(await read).toEqual({ kind: "chosen", candidate: candidates[2] });
  });

  it("answers with the typed text when nothing matches", async () => {
    // A name the provider serves but the catalog does not list has to be reachable: the step that
    // selects a model is the only place it can be given. Whether the name is acceptable is the caller's
    // question, and the caller refuses it with the nearest entry named.
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Model:", candidates });
    await settled();
    for (const character of "claude-sonnet-4-5") {
      fake.send(character);
    }
    fake.send("\r");

    expect(await read).toEqual({ kind: "typed", text: "claude-sonnet-4-5" });
  });

  it("does not treat Enter on nothing at all as an answer", async () => {
    // An empty query with no candidates is an answer to nothing. Accepting it would hand the caller an
    // empty name, and the step would then refuse it with a sentence about a missing value rather than
    // about a wrong one — two different repairs behind one refusal.
    const fake = terminal();
    let answered = false;
    const read = readChoice(fake.terminal, { prompt: "Model:", candidates: [] }).then((outcome) => {
      answered = true;
      return outcome;
    });
    await settled();
    fake.send("\r");
    await settled();
    expect(answered).toBe(false);

    // Still reading, and still able to finish: the read is not left in a state where only a kill works.
    fake.send("x");
    fake.send("\r");
    expect(await read).toEqual({ kind: "typed", text: "x" });
  });

  it("deletes by code point", async () => {
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    for (const character of "qwen") {
      fake.send(character);
    }
    // A Cyrillic `е` arrived where the `n` of `qwen` was meant, and deleting it must remove the whole
    // character rather than half of its encoding — which would leave a replacement character in the
    // query and a list that no longer matches the name the reader can see.
    fake.send("е");
    fake.send("\u007f");
    fake.send("\r");

    expect(await read).toEqual({ kind: "chosen", candidate: candidates[4] });
  });

  it("rejects on Ctrl+C rather than answering with the first row", async () => {
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    fake.send("\u0003");

    await expect(read).rejects.toBeInstanceOf(ChoiceCancelled);
  });

  it("leaves the list out of the transcript", async () => {
    // The chosen value is written by the caller as one line. A frame left behind would show the answer
    // above the question that already recorded it, and a redirected transcript would carry the redraw
    // sequences too.
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    fake.send("\r");
    await read;

    const last = fake.frames.at(-1) ?? "";
    expect(last).not.toContain("OpenAI");
    // Raw mode was entered for the read and left before it settled: a terminal left raw swallows the
    // next prompt's echo and its line editing.
    expect(fake.rawModes).toEqual([true, false]);
    expect(fake.listening()).toBe(0);
  });

  it("refuses to move through a list that is not a terminal", async () => {
    const fake = terminal();
    const notATerminal = {
      input: { ...fake.terminal.input, isTTY: false },
      output: fake.terminal.output,
    } as unknown as Parameters<typeof readChoice>[0];

    await expect(readChoice(notATerminal, { prompt: "Provider:", candidates }))
      .rejects.toBeInstanceOf(ChoiceNeedsTerminal);
  });

  it("does not let an unrecognised escape sequence into the query", async () => {
    // Arrow keys are `ESC [ A`, but the Delete key is `ESC [ 3 ~` and Page Down is `ESC [ 6 ~`. A reader
    // that skips two bytes after `ESC [` leaves the trailing `~` to be typed into the filter, so a
    // keystroke that selects nothing quietly replaces the list with "nothing matches".
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    fake.send("\u001b[3~");

    expect(screenOf(fake.frames)[0]).toBe("Provider:");

    fake.send("\r");
    expect(await read).toEqual({ kind: "chosen", candidate: candidates[0] });
  });

  it("returns to the left margin before redrawing", async () => {
    // A cursor-up moves rows and leaves the column where the previous frame ended. Redrawing from there
    // writes the question into the middle of the line and erases whatever the previous frame had after
    // that column, so the reader sees a row starting at an indent and a half-eaten list above it.
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();
    fake.send("o");
    fake.send("e");

    const screen = screenOf(fake.frames);
    expect(screen[0]).toBe("Provider:  oe");

    fake.send("\r");
    await read;
  });

  it("keeps the cursor row inside the window it draws", async () => {
    // The window is fixed at the first page, so a cursor moved past it is drawn nowhere: the reader
    // presses Down and the highlight vanishes while Enter selects a row they cannot see.
    const many: ChoiceCandidate[] = Array.from({ length: 20 }, (_, index) => ({
      id: `provider-${index}`,
      label: `Provider ${index}`,
    }));
    const fake = terminal();
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates: many, pageSize: 5 });
    await settled();
    for (let press = 0; press < 9; press += 1) fake.send("\u001b[B");

    const screen = screenOf(fake.frames);
    expect(screen.join("\n")).toContain(`${CURSOR_MARK} Provider 9`);

    fake.send("\r");
    expect(await read).toEqual({ kind: "chosen", candidate: many[9] });
  });

  it("returns to the frame's first row, not one row above it", async () => {
    // The frame ends on the row its last candidate is drawn on, so the cursor sits on that row and not on
    // an empty one below it. Moving up by the frame's line count therefore lands one row *above* the
    // frame, and the erase that follows takes the line before the question with it — which is how a list
    // ends up sharing rows with the heading above it.
    //
    // The heading is written before the first frame, as the caller does: it is what the overrun erases.
    const fake = terminal();
    fake.frames.push("heading above the list\n");
    const read = readChoice(fake.terminal, { prompt: "Provider:", candidates });
    await settled();

    fake.send("\u001b[B");
    fake.send("\u001b[B");

    const screen = screenOf(fake.frames);
    expect(screen[0], "the frame overran the row it was written on").toBe("heading above the list");

    fake.send("\r");
    await read;
  });
});
