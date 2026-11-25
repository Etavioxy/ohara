import { describe, expect, it } from "vitest";
import { colourWanted, createStyle, STATE_MARK } from "../../../src/cli/terminal-style.js";

/**
 * `docs/product-experience/cli/onboarding.md`: "Status is never colour alone… Each also carries a word
 * or a symbol, so a terminal without colour, a pipe and a screen reader get the same state."
 *
 * The check that matters is the comparison, not the escape codes: the plain rendering of every state has
 * to say the same thing as the coloured one, or the rule is a comment rather than a property.
 */
describe("terminal style", () => {
  it("says the same thing without colour", () => {
    const coloured = createStyle({ colour: true });
    const plain = createStyle({ colour: false });

    for (const state of ["ok", "fail", "warn"] as const) {
      const withColour = coloured[state]("Credential stored");
      const without = plain[state]("Credential stored");
      // The escapes are the only difference: what is left after removing them is identical, and it
      // still carries the mark and the words.
      expect(withColour.replace(/\u001b\[[0-9;]*m/g, "")).toBe(without);
      expect(without).toContain("Credential stored");
      expect(without).toContain(STATE_MARK[state]);
    }
  });

  it("marks a state with a symbol as well as a colour", () => {
    // A coloured bullet would be one fact in one channel. The symbol is what survives a log file, a pipe
    // and a reader who cannot see the colour.
    expect(createStyle({ colour: false }).fail("nope")).toContain(STATE_MARK.fail);
    expect(createStyle({ colour: false }).warn("unverified")).toContain(STATE_MARK.warn);
    expect(createStyle({ colour: false }).ok("connected")).toContain(STATE_MARK.ok);
  });

  it("carries the position in the step label rather than in a sentence", () => {
    const plain = createStyle({ colour: false });
    // A person returning after an interruption wants to know how much is left; a paragraph about the
    // six steps is the same fact with more to read.
    expect(plain.step("Credential", 3, 6)).toBe("Step 3 of 6  Credential");
  });

  it("emits no escapes at all when colour is off", () => {
    const plain = createStyle({ colour: false });
    const rendered = [
      plain.heading("Onboarding"),
      plain.step("Provider", 2, 6),
      plain.ok("stored"),
      plain.fail("refused"),
      plain.warn("unverified"),
      plain.muted("/home/someone"),
      plain.accent("Sign in with ChatGPT"),
    ].join("\n");

    expect(rendered).not.toContain("\u001b");
  });
});

/**
 * `NO_COLOR` is a request and wins over a terminal; `FORCE_COLOR` is the other direction, for a wrapper
 * that collects text but wants what a terminal would show.
 */
describe("deciding whether to colour", () => {
  it("colours a terminal and does not colour a pipe", () => {
    expect(colourWanted({ isTTY: true }, {})).toBe(true);
    expect(colourWanted({ isTTY: false }, {})).toBe(false);
    expect(colourWanted({}, {})).toBe(false);
  });

  it("lets NO_COLOR win over a terminal", () => {
    // The person who set it did so after seeing this program colour something, so a terminal is not a
    // reason to override them.
    expect(colourWanted({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
  });

  it("lets FORCE_COLOR win over a pipe", () => {
    expect(colourWanted({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
  });

  it("treats an empty value as unset", () => {
    // `NO_COLOR=` is how an empty variable arrives from a shell that exported it, and an empty request
    // is not a request.
    expect(colourWanted({ isTTY: true }, { NO_COLOR: "" })).toBe(true);
  });
});
