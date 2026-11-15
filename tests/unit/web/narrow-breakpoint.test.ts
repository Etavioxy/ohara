import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const stylesheet = fileURLToPath(new URL("../../../app/render/app.css", import.meta.url));

/**
 * `docs/app-design-system.md` §Tokens over literals: "A component that hardcodes
 * a colour, size or duration is a defect."
 *
 * The narrow-window composition is the one rule in this batch that used to carry
 * a width literal of its own. It is now expressed as a Tailwind variant, whose
 * breakpoint is the framework's `--breakpoint-lg` token, so the rule names no
 * size. This check reads the stylesheet for the literal that would reintroduce
 * it; it does not check which component carries the variant, because that is the
 * component's business and the browser lane is what observes the behaviour.
 */
describe("the narrow-window breakpoint", () => {
  it("is not restated as a width literal in the stylesheet", async () => {
    const css = await readFile(stylesheet, "utf8");

    // A bare `@media (max-width: …)` here would be this project choosing a
    // number where the design system says tokens decide.
    expect(css).not.toMatch(/@media\s*\(max-width:/);
  });

  it("declares no breakpoint token of its own", async () => {
    // Tailwind owns the breakpoint scale. A second declaration would let the
    // composition and the utility classes disagree about where the window
    // becomes narrow.
    const css = await readFile(stylesheet, "utf8");

    expect(css).not.toMatch(/--breakpoint-[a-z]+:/);
  });
});
