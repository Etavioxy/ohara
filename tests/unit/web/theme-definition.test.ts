import { describe, expect, it } from "vitest";
import {
  THEME_TOKENS, acceptTheme, contrastRatio, readThemeDefinition, resolveTheme, themeContrastFailures,
} from "../../../app/link/theme-definition.js";

/**
 * `docs/app-design-system.md` §Themes: a user theme "may override any token in the palette and
 * may extend a preset, inheriting the tokens it does not name. It cannot introduce a token the
 * system does not consume… A theme that fails the contrast requirements below is rejected with
 * the failing pair named, not applied and then reported."
 *
 * The rules a user theme can break silently are what is checked here: an unknown token that
 * would do nothing, a missing token that would fall through to the built-in palette while
 * claiming to be custom, and a palette that would be applied before its contrast was measured.
 */
const warmPaper = {
  "color-canvas": "#faf7f2", "color-surface": "#ffffff", "color-surface-raised": "#f3efe8",
  "color-border": "#e2dbd0", "color-border-strong": "#807c74", "color-text": "#1f1d1a",
  "color-text-muted": "#6b6459", "color-accent": "#2f6b4f", "color-accent-contrast": "#ffffff",
  "color-focus": "#2f6b4f", "color-danger": "#a33a2c", "color-warning": "#8a5a12",
  "color-success": "#2f6b4f",
};

const definition = (overrides: Record<string, unknown> = {}) => ({
  themeId: "quiet-green", name: "Quiet Green", version: 1, appearance: "light" as const,
  tokens: {}, ...overrides,
});

describe("theme definitions", () => {
  it("refuses a token the system does not consume", () => {
    const read = readThemeDefinition(definition({ tokens: { "--color-connection-live": "#00ff00" } }));

    // An unknown token would silently do nothing, so the theme is refused rather than cleaned.
    expect("failures" in read && read.failures[0]).toMatchObject({ field: "tokens.--color-connection-live" });
  });

  it("accepts a token written with or without its custom-property prefix", () => {
    const bare = readThemeDefinition(definition({ tokens: { "color-text": "#111111" } }));
    const prefixed = readThemeDefinition(definition({ tokens: { "--color-text": "#111111" } }));

    expect("definition" in bare ? bare.definition.tokens : undefined).toEqual({ "color-text": "#111111" });
    expect("definition" in prefixed ? prefixed.definition.tokens : undefined).toEqual({ "color-text": "#111111" });
  });

  it("requires a theme that extends nothing to name every token", () => {
    const resolved = resolveTheme({ ...definition(), tokens: { "color-text": "#111111" } });

    // Falling through to the built-in palette would apply colours the reader never chose.
    expect("failures" in resolved && resolved.failures.length).toBe(THEME_TOKENS.length - 1);
  });

  it("inherits the tokens a theme does not name from the preset it extends", () => {
    const resolved = resolveTheme({ ...definition(), extends: "warm-paper", tokens: { "color-accent": "#7a4bd0" } }, { "warm-paper": warmPaper });

    expect("tokens" in resolved ? resolved.tokens["color-accent"] : undefined).toBe("#7a4bd0");
    expect("tokens" in resolved ? resolved.tokens["color-canvas"] : undefined).toBe("#faf7f2");
    // An unknown preset is a failure, not an empty inheritance.
    expect(resolveTheme({ ...definition(), extends: "no-such-preset" }, {})).toMatchObject({ failures: [{ field: "extends" }] });
  });

  it("measures contrast the way the built-in palette is measured", () => {
    // The shipped warm-paper palette passes; the same measurement applied to it must agree.
    expect(themeContrastFailures(warmPaper as never)).toEqual([]);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("not a colour", "#ffffff")).toBeUndefined();
  });

  it("names every failing pair rather than the first", () => {
    const lowContrast = { ...warmPaper, "color-text": "#fbfbfb", "color-text-muted": "#fafafa" };
    const fields = themeContrastFailures(lowContrast as never).map((failure) => failure.field);

    // Both text tokens fail against three surfaces, so a reader fixing one at a time learns all
    // of them from one rejection.
    expect(fields.length).toBeGreaterThan(2);
    expect(fields).toContain("color-text on color-canvas");
    expect(fields).toContain("color-text-muted on color-surface");
  });

  it("accepts only a theme that resolved and measured, so tokens cannot be applied unmeasured", () => {
    const accepted = acceptTheme(definition({ extends: "warm-paper" }), { "warm-paper": warmPaper });
    expect(accepted).toMatchObject({ kind: "accepted" });

    const rejected = acceptTheme(definition({ extends: "warm-paper", tokens: { "color-text": "#fdfdfd" } }), { "warm-paper": warmPaper });
    expect(rejected.kind).toBe("rejected");
    // No tokens come out of a rejected theme, so a caller has nothing it could apply.
    expect(rejected).not.toHaveProperty("tokens");
  });
});
