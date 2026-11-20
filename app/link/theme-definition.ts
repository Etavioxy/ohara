/**
 * User-defined themes.
 *
 * `docs/app-design-system.md` §Themes: "The application ships presets and accepts user-defined
 * ones through the same schema, so a custom theme is not a second mechanism." A theme "may
 * override any token in the palette and may extend a preset, inheriting the tokens it does not
 * name. It cannot introduce a token the system does not consume, because an unknown token
 * would silently do nothing. A theme that fails the contrast requirements below is rejected
 * with the failing pair named, not applied and then reported."
 *
 * So this module does three things and nothing else: it validates a definition, it resolves the
 * tokens through `extends`, and it measures the resolved palette against the documented
 * thresholds. It never applies a theme it rejected, and it never fills a missing token with a
 * guess — an unresolved token makes the theme invalid rather than rendering in an inherited
 * colour the reader did not choose.
 */

/**
 * The palette tokens a theme may override.
 *
 * Exactly the set `§Themes` tabulates, because those are the tokens the stylesheet declares as
 * `light-dark()` pairs and the ones every alias is built from. A definition naming anything
 * else is refused: `--color-connection-live` is an alias of `--color-success`, so letting a
 * theme set both would create two sources for one colour.
 */
export const THEME_TOKENS = [
  "color-canvas", "color-surface", "color-surface-raised", "color-border", "color-border-strong",
  "color-text", "color-text-muted", "color-accent", "color-accent-contrast", "color-focus",
  "color-danger", "color-warning", "color-success",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

/** One theme as a file carries it. */
export interface ThemeDefinition {
  themeId: string;
  name: string;
  version: number;
  appearance: "light" | "dark";
  tokens: Partial<Record<ThemeToken, string>>;
  /** The preset this theme inherits every token it does not name. */
  extends?: string;
}

/** Why a definition was refused, addressed to the field that caused it. */
export interface ThemeFailure {
  field: string;
  reason: string;
}

/**
 * The pairs the palette's contrast is measured on.
 *
 * The same pairs `tests/unit/web/contrast.test.ts` measures the built-in palette against, so a
 * user theme is held to the thresholds the shipped palettes meet rather than to a weaker rule
 * invented for it. `minimum` is the documented threshold for that kind of reading.
 */
const CONTRAST_PAIRS: readonly { foreground: ThemeToken; background: ThemeToken; minimum: number; why: string }[] = [
  { foreground: "color-text", background: "color-canvas", minimum: 4.5, why: "body text on the canvas" },
  { foreground: "color-text", background: "color-surface", minimum: 4.5, why: "body text on a surface" },
  { foreground: "color-text", background: "color-surface-raised", minimum: 4.5, why: "body text on a raised surface" },
  { foreground: "color-text-muted", background: "color-canvas", minimum: 4.5, why: "muted text on the canvas" },
  { foreground: "color-text-muted", background: "color-surface", minimum: 4.5, why: "muted text on a surface" },
  { foreground: "color-text-muted", background: "color-surface-raised", minimum: 4.5, why: "muted text on a raised surface" },
  { foreground: "color-accent-contrast", background: "color-accent", minimum: 4.5, why: "a primary-action label on the accent" },
  { foreground: "color-danger", background: "color-surface", minimum: 4.5, why: "a refusal message on a surface" },
  { foreground: "color-warning", background: "color-surface", minimum: 4.5, why: "a warning on a surface" },
  { foreground: "color-success", background: "color-surface", minimum: 4.5, why: "a success line on a surface" },
  { foreground: "color-border-strong", background: "color-surface", minimum: 3, why: "a control boundary on a surface" },
  { foreground: "color-border-strong", background: "color-canvas", minimum: 3, why: "a control boundary on the canvas" },
  { foreground: "color-border-strong", background: "color-surface-raised", minimum: 3, why: "a control boundary on a raised surface" },
];

/** A hex colour as channels, or `undefined` when the value is not one. */
function hexChannels(value: string): [number, number, number] | undefined {
  const hex = value.trim().replace(/^#/, "");
  // Three-digit form is accepted because a theme file is hand-written and `#fff` is
  // unambiguous; anything else is refused rather than parsed loosely.
  const expanded = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return undefined;
  return [0, 2, 4].map((offset) => Number.parseInt(expanded.slice(offset, offset + 2), 16)) as [number, number, number];
}

/** WCAG 2.x relative luminance. */
function luminance([red, green, blue]: [number, number, number]): number {
  const channel = (raw: number): number => {
    const value = raw / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

/** The contrast ratio between two colours, as WCAG states it. */
export function contrastRatio(foreground: string, background: string): number | undefined {
  const first = hexChannels(foreground);
  const second = hexChannels(background);
  if (first === undefined || second === undefined) return undefined;
  const light = luminance(first);
  const dark = luminance(second);
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
}

/**
 * Reads a theme definition from an untrusted value.
 *
 * Every field is checked rather than defaulted: a definition missing its appearance or naming
 * an unknown token is a file the reader has to fix, and filling the gap here would apply
 * something they did not write.
 */
export function readThemeDefinition(value: unknown): { definition: ThemeDefinition } | { failures: ThemeFailure[] } {
  const failures: ThemeFailure[] = [];
  if (typeof value !== "object" || value === null) {
    return { failures: [{ field: "theme", reason: "A theme definition is an object." }] };
  }
  const record = value as Record<string, unknown>;

  const themeId = record["themeId"];
  if (typeof themeId !== "string" || themeId.trim().length === 0) {
    failures.push({ field: "themeId", reason: "A theme needs an identifier." });
  }
  const name = record["name"];
  if (typeof name !== "string" || name.trim().length === 0) {
    failures.push({ field: "name", reason: "A theme needs a name." });
  }
  const version = record["version"];
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    failures.push({ field: "version", reason: "Version is a positive integer." });
  }
  const appearance = record["appearance"];
  if (appearance !== "light" && appearance !== "dark") {
    failures.push({ field: "appearance", reason: "Appearance is light or dark." });
  }
  const extendsPreset = record["extends"];
  if (extendsPreset !== undefined && typeof extendsPreset !== "string") {
    failures.push({ field: "extends", reason: "An extended preset is named by its id." });
  }

  const rawTokens = record["tokens"];
  const tokens: Partial<Record<ThemeToken, string>> = {};
  if (typeof rawTokens !== "object" || rawTokens === null) {
    failures.push({ field: "tokens", reason: "A theme declares the tokens it overrides." });
  } else {
    for (const [key, tokenValue] of Object.entries(rawTokens as Record<string, unknown>)) {
      // The name may be written with its `--` prefix, because that is how it appears in the
      // stylesheet the reader is copying from.
      const bare = key.startsWith("--") ? key.slice(2) : key;
      if (!(THEME_TOKENS as readonly string[]).includes(bare)) {
        failures.push({ field: `tokens.${key}`, reason: "This token is not one the system consumes." });
        continue;
      }
      if (typeof tokenValue !== "string" || hexChannels(tokenValue) === undefined) {
        failures.push({ field: `tokens.${key}`, reason: "A token value is a hex colour." });
        continue;
      }
      tokens[bare as ThemeToken] = tokenValue;
    }
  }

  if (failures.length > 0) return { failures };
  return {
    definition: {
      themeId: themeId as string,
      name: name as string,
      version: version as number,
      appearance: appearance as "light" | "dark",
      tokens,
      ...(typeof extendsPreset === "string" ? { extends: extendsPreset } : {}),
    },
  };
}

/**
 * Resolves a definition's tokens, inheriting the ones it does not name.
 *
 * `presets` maps a preset id to its palette. A definition extending nothing must name every
 * token, because there is nothing to inherit from and a missing colour would otherwise fall
 * through to the built-in palette while claiming to be a custom theme.
 */
export function resolveTheme(
  definition: ThemeDefinition,
  presets: Readonly<Record<string, Partial<Record<ThemeToken, string>>>> = {},
): { tokens: Record<ThemeToken, string> } | { failures: ThemeFailure[] } {
  const inherited = definition.extends === undefined ? {} : presets[definition.extends];
  if (definition.extends !== undefined && inherited === undefined) {
    return { failures: [{ field: "extends", reason: `No preset named ${definition.extends}.` }] };
  }
  const merged = { ...inherited, ...definition.tokens };
  const missing = THEME_TOKENS.filter((token) => merged[token] === undefined);
  if (missing.length > 0) {
    return {
      failures: missing.map((token) => ({
        field: `tokens.${token}`,
        reason: definition.extends === undefined
          ? "A theme that extends nothing must name every palette token."
          : "The extended preset does not provide this token.",
      })),
    };
  }
  return { tokens: merged as Record<ThemeToken, string> };
}

/**
 * The contrast pairs a resolved palette fails.
 *
 * Returns every failing pair rather than the first, because the contract's rejection names the
 * failing pair and a reader fixing one colour at a time should not have to re-import to find the
 * next one. `scheme` is not reported: a user theme is one appearance, so there is one palette.
 */
export function themeContrastFailures(tokens: Record<ThemeToken, string>): ThemeFailure[] {
  const failures: ThemeFailure[] = [];
  for (const { foreground, background, minimum, why } of CONTRAST_PAIRS) {
    const ratio = contrastRatio(tokens[foreground], tokens[background]);
    if (ratio === undefined) {
      failures.push({ field: `${foreground}/${background}`, reason: "A token is not a colour." });
      continue;
    }
    if (ratio < minimum) {
      failures.push({
        field: `${foreground} on ${background}`,
        reason: `${why} is ${ratio.toFixed(2)}:1, below ${minimum}:1.`,
      });
    }
  }
  return failures;
}

/**
 * Validates a definition and, if it holds up, returns the tokens to apply.
 *
 * One call rather than three, so a caller cannot apply a theme it never measured: the only way
 * to get tokens out of this function is for the theme to have passed both resolution and
 * contrast.
 */
export function acceptTheme(
  value: unknown,
  presets: Readonly<Record<string, Partial<Record<ThemeToken, string>>>> = {},
): { kind: "accepted"; definition: ThemeDefinition; tokens: Record<ThemeToken, string> } | { kind: "rejected"; failures: ThemeFailure[] } {
  const read = readThemeDefinition(value);
  if ("failures" in read) return { kind: "rejected", failures: read.failures };
  const resolved = resolveTheme(read.definition, presets);
  if ("failures" in resolved) return { kind: "rejected", failures: resolved.failures };
  const contrast = themeContrastFailures(resolved.tokens);
  if (contrast.length > 0) return { kind: "rejected", failures: contrast };
  return { kind: "accepted", definition: read.definition, tokens: resolved.tokens };
}

/** The custom-property declaration a resolved palette applies as. */
export function themeDeclarations(tokens: Record<ThemeToken, string>): Record<string, string> {
  return Object.fromEntries(THEME_TOKENS.map((token) => [`--${token}`, tokens[token]]));
}
