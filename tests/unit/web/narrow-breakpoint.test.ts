import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL("../../../app/", import.meta.url));
const stylesheet = join(webRoot, "render", "app.css");
const renderRoot = join(webRoot, "render");

/**
 * `docs/app-design-system.md` §Spacing, radius and elevation: "The narrow
 * composition is decided at one width … The number is named here once; a
 * component states the condition."
 *
 * One home means every other place either names a token or names nothing. Tailwind
 * owns the breakpoint scale, so the shell writes `max-lg` and the stylesheet
 * declares no width of its own; a literal in either place would be a second home
 * the document cannot keep in step.
 */
async function shellFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && (entry.name.endsWith(".svelte") || entry.name.endsWith(".css")))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("reduced motion", () => {
  it("zeroes the motion tokens and every animation under the media query", async () => {
    // `docs/app-design-system.md` §Motion: a reader who asks for reduced motion
    // gets no in-flight transition. The rule is a stylesheet fact, so it is checked
    // here rather than in a browser: the browser lane pins `reduce` for stable
    // screenshots, which records the preference without ever exercising the
    // opposite one.
    const css = await readFile(stylesheet, "utf8");
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";

    expect(block, "the stylesheet declares no reduced-motion rule").not.toBe("");
    // The tokens first: a component that animates through them stops on its own.
    expect(block).toMatch(/--motion-fast:\s*0ms/);
    expect(block).toMatch(/--motion-base:\s*0ms/);
    // And the properties a component could have set directly.
    expect(block).toMatch(/animation-duration:\s*0ms\s*!important/);
    expect(block).toMatch(/transition-duration:\s*0ms\s*!important/);
  });
});

describe("the narrow-window breakpoint", () => {
  it("is not restated as a width literal in the stylesheet", async () => {
    const css = await readFile(stylesheet, "utf8");

    // A bare `@media (max-width: …)` here would be this project choosing a number
    // where the design system names it once.
    expect(css).not.toMatch(/@media\s*\(max-width:/);
  });

  it("declares no breakpoint token of its own", async () => {
    // Tailwind owns the breakpoint scale. A second declaration would let the
    // composition and the utility classes disagree about where the window
    // becomes narrow.
    expect(await readFile(stylesheet, "utf8")).not.toMatch(/--breakpoint-[a-z]+:/);
  });

  it("names no absolute width for a breakpoint in a component", async () => {
    // The components are the other half of "named here once": a `min-width: 60rem`
    // written into a class or a style attribute would decide the composition
    // without the document knowing. Only absolute lengths are refused — a
    // percentage or the one-pixel clip is not a breakpoint.
    //
    // The range form is checked too. `@media (width < 64rem)` says the same thing as
    // `@media (max-width: 64rem)` and slipped past the earlier pattern, which looked only for
    // the `min-width:`/`max-width:` spelling — so a component could name the breakpoint and
    // the check would call it clean.
    for (const file of await shellFiles(renderRoot)) {
      const source = await readFile(file, "utf8");
      const named = [
        ...source.matchAll(/(?:\b(?:min|max)-width:\s*)(\d+(?:\.\d+)?)(rem|px|em)/g),
        ...source.matchAll(/\(\s*width\s*[<>]=?\s*(\d+(?:\.\d+)?)(rem|px|em)\s*\)/g),
      ].map((match) => match[0]);
      expect(named, `${relative(webRoot, file)} names a breakpoint width`).toEqual([]);
    }
  });
});
