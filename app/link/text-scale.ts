/**
 * The device-local text size preference.
 *
 * `docs/app-design-system.md` §Type scale: "Body, code and interface labels scale by the same
 * ratio, so relative hierarchy is preserved." And: "The bounds are deployment configuration, not
 * fixed numbers here; a value outside them is clamped rather than accepted." And: "When
 * system-level text scaling and the user's text size both apply, the larger effective size is
 * rendered rather than the two being multiplied."
 *
 * The last rule is why this module computes an effective size instead of writing a `font-size`
 * the browser then scales again: multiplying both would render text neither the reader nor the
 * platform asked for.
 */

/** The preference as it is stored. */
export interface TextScalePreference {
  baseRem: number;
  ratio: number;
}

/** The deployment's bounds; the caller supplies them. */
export interface TextScaleBounds {
  baseRem: { min: number; max: number };
  ratio: { min: number; max: number };
}

/**
 * The bounds this build uses.
 *
 * The document deliberately names no numbers, so these are a deployment choice recorded here
 * rather than a limit the design system states. They keep the smallest body text above the
 * readability floor the rest of the shell assumes and cap the largest at a size prose still
 * wraps at the reading measure.
 */
export const DEFAULT_TEXT_SCALE_BOUNDS: TextScaleBounds = {
  baseRem: { min: 0.8125, max: 1.5 },
  ratio: { min: 0.85, max: 1.6 },
};

/** The defaults the design system names. */
export const DEFAULT_TEXT_SCALE: TextScalePreference = { baseRem: 0.9375, ratio: 1 };

/** Clamps one value into the range it must fall in. */
function clamp(value: number, range: { min: number; max: number }): number {
  return Math.min(Math.max(value, range.min), range.max);
}

/**
 * Reads a stored preference into the bounds.
 *
 * A value outside the bounds is clamped rather than refused, which is what the contract asks for.
 * A value that is not a finite number at all falls back to the default: clamping `NaN` would
 * produce `NaN`, and a stylesheet given that value drops the declaration silently.
 */
export function readTextScale(
  value: unknown,
  bounds: TextScaleBounds = DEFAULT_TEXT_SCALE_BOUNDS,
): TextScalePreference {
  if (typeof value !== "object" || value === null) return DEFAULT_TEXT_SCALE;
  const record = value as Record<string, unknown>;
  const baseRem = record["baseRem"];
  const ratio = record["ratio"];
  return {
    baseRem: typeof baseRem === "number" && Number.isFinite(baseRem)
      ? clamp(baseRem, bounds.baseRem) : DEFAULT_TEXT_SCALE.baseRem,
    ratio: typeof ratio === "number" && Number.isFinite(ratio)
      ? clamp(ratio, bounds.ratio) : DEFAULT_TEXT_SCALE.ratio,
  };
}

/**
 * The type scale a preference resolves to, as the tokens the stylesheet declares.
 *
 * Every step is the base multiplied by the ratio raised to its own exponent, so the hierarchy's
 * shape is the ratio and its size is the base. Returning the tokens rather than one `font-size`
 * is what keeps body, labels and code scaling together: a caller applies all of them or the
 * hierarchy stops being one.
 */
export function typeScaleTokens(
  preference: TextScalePreference,
  bounds: TextScaleBounds = DEFAULT_TEXT_SCALE_BOUNDS,
): Record<string, string> {
  const { baseRem, ratio } = readTextScale(preference, bounds);
  // The steps are the ones `app/render/app.css` declares, by their exponent from the base.
  const steps: readonly [token: string, exponent: number][] = [
    ["--text-sm", -0.5], ["--text-base", 0], ["--text-lg", 1], ["--text-xl", 2],
  ];
  return Object.fromEntries(steps.map(([token, exponent]) => [
    token, `${(baseRem * ratio ** exponent).toFixed(4)}rem`,
  ]));
}

/**
 * The larger of the two sizes, rather than their product.
 *
 * `systemScale` is the platform's own factor (`devicePixelRatio`-adjacent, read from
 * `window.visualViewport` or an equivalent source by the caller). The contract's rule is that
 * both applying renders the larger, so this takes the maximum of the two factors and applies it
 * once.
 */
export function effectiveScaleFactor(preference: TextScalePreference, systemScale: number): number {
  const userFactor = preference.ratio * (preference.baseRem / DEFAULT_TEXT_SCALE.baseRem);
  if (!Number.isFinite(systemScale) || systemScale <= 0) return userFactor;
  return Math.max(userFactor, systemScale);
}
