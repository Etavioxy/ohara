import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const renderRoot = fileURLToPath(new URL("../../../app/render/", import.meta.url));

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

/**
 * `docs/app-design-system.md` §Typography gives `--font-reading` to long-form
 * documents and reports, and `--measure-reading` bounds their line length. A
 * token nothing consumes is a declaration, not a design: the prose falls back to
 * the UI stack and the reading measure is the only thing that changed.
 *
 * These checks read the pair the contract pairs. Which component holds the prose
 * is the component's business, so naming one here would fail the day a second
 * long-form surface legitimately adopts the token.
 */
describe("reading typography", () => {
  it("declares the reading stack and gives it at least one consumer", async () => {
    const stylesheet = await readFile(join(renderRoot, "app.css"), "utf8");
    expect(stylesheet).toMatch(/--font-reading:\s*[a-z-]+.*serif/s);

    const files = await filesUnder(renderRoot);
    let consumers = 0;
    for (const file of files) {
      if (!file.endsWith(".svelte")) continue;
      const source = await readFile(file, "utf8");
      if (source.includes("var(--font-reading)")) consumers += 1;
    }

    expect(consumers, "no component sets prose in the reading stack").toBeGreaterThan(0);
  });

  it("keeps the reading measure and the reading stack on the same element", async () => {
    // A serif line at UI width is not long-form reading and a UI-stack line at
    // the reading measure is a wall of small type; the two belong together, so
    // an element that sets one sets the other.
    const files = await filesUnder(renderRoot);
    const offenders: string[] = [];

    for (const file of files) {
      if (!file.endsWith(".svelte")) continue;
      const source = await readFile(file, "utf8");
      for (const line of source.split("\n")) {
        if (!line.includes("var(--measure-reading)")) continue;
        if (!line.includes("var(--font-reading)")) offenders.push(`${relative(renderRoot, file)}: ${line.trim()}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

/**
 * `docs/app-design-system.md` §Accessibility requires every control to be
 * reachable and named, and §Keyboard that every shortcut is discoverable. A
 * character used as a control's icon is a font dependency: `×` and `⇥` render at
 * different weights and sizes per platform, and some fall back to a missing-glyph
 * box. A status shape is different — the contract asks for one — so this checks
 * controls, not status carriers.
 */
describe("control icons", () => {
  it("draws a control's icon instead of borrowing a character from the text font", async () => {
    const files = await filesUnder(renderRoot);
    const offenders: string[] = [];

    for (const file of files) {
      if (!file.endsWith(".svelte")) continue;
      const source = await readFile(file, "utf8");
      // A button whose entire content is one glyph: the character is standing in
      // for a drawing, so it depends on the reader's text font to be legible.
      for (const match of source.matchAll(/>\s*([\p{So}\p{Sm}×✕●▶⏸■⊘◌⇥⇩])\s*<\/button>/gu)) {
        const position = source.slice(0, match.index).split("\n").length;
        offenders.push(`${relative(renderRoot, file)}:${position} uses "${match[1]}"`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
