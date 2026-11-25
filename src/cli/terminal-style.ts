/**
 * Colour and symbols for the terminal, with the information carried by the symbol.
 *
 * `docs/product-experience/cli/onboarding.md`: "Status is never colour alone. Accent marks the current
 * step and the choices that advance it, success a verified profile, danger a refusal and a provider's
 * own error, warning a profile written but never verified, and muted a note, a path or a default. Each
 * also carries a word or a symbol, so a terminal without colour, a pipe and a screen reader get the
 * same state."
 *
 * The rule is the reason this is a module rather than escape codes at the call sites: a colour applied
 * where the text already says the same thing is decoration, and a colour applied *instead* of the text
 * is a state that half the readers cannot see. Every method here returns text that still reads with the
 * escapes removed, and `colour: false` is therefore never a different message.
 *
 * Off by default unless told otherwise. A writer that guesses from the environment gets it wrong in
 * both directions: `NO_COLOR` set in a terminal is a choice, and a CI log that is not a terminal is not
 * the same fact as a person who asked for plain text.
 */

export interface TerminalStyle {
  /** The section a run is in: a step title, `Written`, `Next`. */
  heading(text: string): string;
  /** The label a step is introduced with, e.g. `Step 3 of 6  Credential`. */
  step(text: string, index: number, total: number): string;
  /** Something that finished and can be relied on. */
  ok(text: string): string;
  /** Something that did not, or will not. */
  fail(text: string): string;
  /** Something written but not verified, or a value the run did not decide. */
  warn(text: string): string;
  /** A note, a path, a default: present but not the point. */
  muted(text: string): string;
  /** The choices that advance the current step. */
  accent(text: string): string;
  /** Reports whether colour is being emitted, so a caller can skip building what it would colour. */
  readonly colour: boolean;
}

const ESC = "\u001b[";
const RESET = `${ESC}0m`;
const COLOUR = {
  accent: `${ESC}36m`,
  ok: `${ESC}32m`,
  fail: `${ESC}31m`,
  warn: `${ESC}33m`,
  muted: `${ESC}2m`,
  heading: `${ESC}1m`,
} as const;

/** The symbols each state carries, so the state survives a terminal without colour. */
export const STATE_MARK = {
  ok: "✓",
  fail: "✕",
  warn: "!",
  note: "·",
} as const;

export interface CreateStyleOptions {
  /** Whether to emit escape sequences. The caller decides from the stream, not from this module. */
  colour: boolean;
}

export function createStyle(options: CreateStyleOptions): TerminalStyle {
  const paint = (code: string, text: string): string => (options.colour ? `${code}${text}${RESET}` : text);
  return {
    colour: options.colour,
    heading: (text) => paint(COLOUR.heading, text),
    // The position is part of the label rather than a separate line: a person returning after an
    // interruption wants to know how much is left without reading a paragraph about it.
    step: (text, index, total) => `${paint(COLOUR.heading, `Step ${index} of ${total}`)}  ${text}`,
    ok: (text) => `${paint(COLOUR.ok, STATE_MARK.ok)} ${paint(COLOUR.ok, text)}`,
    fail: (text) => `${paint(COLOUR.fail, STATE_MARK.fail)} ${paint(COLOUR.fail, text)}`,
    warn: (text) => `${paint(COLOUR.warn, STATE_MARK.warn)} ${paint(COLOUR.warn, text)}`,
    muted: (text) => paint(COLOUR.muted, text),
    accent: (text) => paint(COLOUR.accent, text),
  };
}

/**
 * Whether a stream should be coloured.
 *
 * `NO_COLOR` is a request and wins over everything, including a terminal: a person who set it did so
 * after seeing this program colour something. `FORCE_COLOR` is the other direction, for a wrapper that
 * collects output as text but wants what a terminal would show.
 */
export function colourWanted(stream: { isTTY?: boolean }, environment: Record<string, string | undefined>): boolean {
  if (environment["NO_COLOR"] !== undefined && environment["NO_COLOR"] !== "") return false;
  if (environment["FORCE_COLOR"] !== undefined && environment["FORCE_COLOR"] !== "") return true;
  return stream.isTTY === true;
}
