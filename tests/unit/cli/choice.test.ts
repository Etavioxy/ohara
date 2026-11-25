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
});
