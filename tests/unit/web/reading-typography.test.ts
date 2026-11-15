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
 * documents and reports. A token nothing consumes is a declaration, not a
 * design: the prose falls back to the UI stack and the reading measure is the
 * only thing that changed.
 */
describe("reading typography", () => {
  it("sets the long-form body in the reading stack, not the UI stack", async () => {
    const files = await filesUnder(renderRoot);
    const users: string[] = [];

    for (const file of files) {
      const source = await readFile(file, "utf8");
      if (source.includes("var(--font-reading)")) users.push(relative(renderRoot, file));
    }

    expect(users).toEqual(["components/TrajectoryList.svelte"]);
  });

  it("keeps the reading measure on the same elements as the reading stack", async () => {
    // A serif line at UI width is not long-form reading; the two belong together,
    // so an element that sets one sets the other.
    const source = await readFile(join(renderRoot, "components/TrajectoryList.svelte"), "utf8");

    for (const line of source.split("\n")) {
      if (line.includes("var(--measure-reading)")) expect(line).toContain("var(--font-reading)");
    }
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
