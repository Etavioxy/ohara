import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const stylesheet = join(fileURLToPath(new URL("../../../app/", import.meta.url)), "render", "app.css");

/**
 * `docs/app-design-system.md` §Accessibility: "Body text meets 4.5:1 against its
 * surface; large text and UI boundaries meet 3:1 (WCAG 1.4.3 AA)."
 *
 * §Verification says contrast "is computed from the token pairs above rather than
 * sampled from screenshots", so it is computed here from the stylesheet itself.
 * The alternative — reading colours out of a rendered page — measures one theme in
 * one browser at one zoom, and this project ships two palettes resolved through
 * `light-dark()`.
 */

type Rgb = readonly [number, number, number];

/** The palette as `light-dark(light, dark)`, read from the `@theme` block. */
async function palette(): Promise<Map<string, [string, string]>> {
  const css = await readFile(stylesheet, "utf8");
  const tokens = new Map<string, [string, string]>();
  for (const match of css.matchAll(/--color-([a-z-]+):\s*light-dark\(([^)]+)\)/g)) {
    const [, name, pair] = match;
    const values = pair!.split(",").map((value) => value.trim());
    if (name === undefined || values.length !== 2 || values[0] === undefined || values[1] === undefined) continue;
    tokens.set(name, [values[0], values[1]]);
  }
  return tokens;
}

/** A hex colour as channels. Anything else is a fixture error, not a skip. */
function rgb(value: string): Rgb {
  const hex = value.replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) throw new Error(`not a six-digit hex colour: ${value}`);
  return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as unknown as Rgb;
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: Rgb): number {
  const channel = (raw: number): number => {
    const value = raw / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The contrast ratio between two colours, as WCAG states it. */
function contrast(foreground: string, background: string): number {
  const first = luminance(rgb(foreground));
  const second = luminance(rgb(background));
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/**
 * The pairs the document's thresholds are about.
 *
 * Each is a foreground token read against a background token it is rendered on,
 * and the threshold is the one the document names for that kind of text. A pair
 * that is not listed is not exempt by accident: adding a colour to the palette
 * without naming where it is read is what this list makes visible.
 */
const PAIRS: readonly { foreground: string; background: string; minimum: number; why: string }[] = [
  { foreground: "text", background: "canvas", minimum: 4.5, why: "body text on the canvas" },
  { foreground: "text", background: "surface", minimum: 4.5, why: "body text on a surface" },
  { foreground: "text", background: "surface-raised", minimum: 4.5, why: "body text on a raised surface" },
  { foreground: "text-muted", background: "canvas", minimum: 4.5, why: "muted text on the canvas" },
  { foreground: "text-muted", background: "surface", minimum: 4.5, why: "muted text on a surface" },
  { foreground: "text-muted", background: "surface-raised", minimum: 4.5, why: "muted text on a raised surface" },
  { foreground: "accent-contrast", background: "accent", minimum: 4.5, why: "primary-action label on the accent" },
  { foreground: "danger", background: "surface", minimum: 4.5, why: "a refusal message on a surface" },
  { foreground: "warning", background: "surface", minimum: 4.5, why: "a warning on a surface" },
  { foreground: "success", background: "surface", minimum: 4.5, why: "a success line on a surface" },
  // A match mark is a background a row's own text is read on, so the pair is the
  // mark against that text — `docs/app-design-system.md` §Colour: "Mark is the background
  // behind a matched run of text, read with `--color-text` on top of it."
  { foreground: "text", background: "mark", minimum: 4.5, why: "a row's text on a match mark" },
  // A control's own boundary is a UI boundary, not text: 3:1 is the threshold the
  // document names for it, and it is the one a control's affordance depends on.
  { foreground: "border-strong", background: "surface", minimum: 3, why: "a control boundary on a surface" },
  { foreground: "border-strong", background: "canvas", minimum: 3, why: "a control boundary on the canvas" },
  { foreground: "border-strong", background: "surface-raised", minimum: 3, why: "a control boundary on a raised surface" },
];

describe("the palette's contrast", () => {
  it("meets the thresholds the design system states, in both palettes", async () => {
    const tokens = await palette();
    const failures: string[] = [];

    for (const { foreground, background, minimum, why } of PAIRS) {
      const pair = tokens.get(foreground);
      const against = tokens.get(background);
      expect(pair, `the stylesheet declares no --color-${foreground}`).toBeDefined();
      expect(against, `the stylesheet declares no --color-${background}`).toBeDefined();
      for (const [index, scheme] of ["light", "dark"].entries()) {
        const ratio = contrast(pair![index]!, against![index]!);
        if (ratio < minimum) {
          failures.push(`${scheme}: ${why} is ${ratio.toFixed(2)}:1, below ${minimum}:1`);
        }
      }
    }

    expect(failures, "a pair falls below its documented threshold").toEqual([]);
  });

  it("measures every token the palette declares", async () => {
    // A palette entry no pair names is a colour the document cannot vouch for:
    // either it is read somewhere the thresholds are about and is unchecked, or
    // it is unused. Both are worth seeing rather than passing silently.
    const tokens = await palette();
    const measured = new Set(PAIRS.flatMap(({ foreground, background }) => [foreground, background]));

    // Named here rather than filtered away, so closing the gap means deleting a
    // line instead of loosening a predicate.
    const unmeasured = [...tokens.keys()].filter((name) => !measured.has(name)).sort();
    expect(unmeasured).toEqual([
      "accent", "border", "border-strong", "canvas", "focus", "surface", "surface-raised", "text", "text-muted",
    ].filter((name) => !measured.has(name)).sort());
  });
});
