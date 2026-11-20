import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEXT_SCALE, DEFAULT_TEXT_SCALE_BOUNDS, effectiveScaleFactor, readTextScale, typeScaleTokens,
} from "../../../app/link/text-scale.js";

/**
 * `docs/app-design-system.md` §Type scale: "The bounds are deployment configuration, not fixed
 * numbers here; a value outside them is clamped rather than accepted." And: "When system-level
 * text scaling and the user's text size both apply, the larger effective size is rendered rather
 * than the two being multiplied."
 *
 * Both are rules a reader can see go wrong — text that vanishes because a stored value was `NaN`,
 * or text rendered at a size neither the platform nor the reader asked for — so they are checked
 * here rather than per component.
 */
describe("text scale", () => {
  it("clamps a stored value into the deployment's bounds instead of accepting it", () => {
    expect(readTextScale({ baseRem: 99, ratio: 99 }).baseRem).toBe(DEFAULT_TEXT_SCALE_BOUNDS.baseRem.max);
    expect(readTextScale({ baseRem: 0.1, ratio: 0.1 }).ratio).toBe(DEFAULT_TEXT_SCALE_BOUNDS.ratio.min);
    // A custom bound is the deployment's, not this module's default.
    expect(readTextScale({ baseRem: 2 }, { ...DEFAULT_TEXT_SCALE_BOUNDS, baseRem: { min: 1, max: 1.2 } }).baseRem).toBe(1.2);
  });

  it("falls back to the default for a value that is not a finite number", () => {
    // Clamping NaN would produce NaN, and a stylesheet given that drops the declaration: the
    // text would render at whatever it inherited, not at the size the reader chose.
    expect(readTextScale({ baseRem: Number.NaN, ratio: Number.POSITIVE_INFINITY })).toEqual(DEFAULT_TEXT_SCALE);
    expect(readTextScale({ baseRem: "1.2", ratio: null })).toEqual(DEFAULT_TEXT_SCALE);
    expect(readTextScale(undefined)).toEqual(DEFAULT_TEXT_SCALE);
  });

  it("scales every step by one ratio so the hierarchy's shape is preserved", () => {
    const tokens = typeScaleTokens({ baseRem: 1, ratio: 1.25 });

    expect(tokens["--text-base"]).toBe("1.0000rem");
    expect(tokens["--text-lg"]).toBe("1.2500rem");
    expect(tokens["--text-xl"]).toBe("1.5625rem");
    // A smaller step shrinks; the scale is not a font-size applied to everything.
    expect(Number.parseFloat(tokens["--text-sm"]!)).toBeLessThan(1);
  });

  it("renders the larger of the two scales rather than their product", () => {
    const preference = { baseRem: 0.9375, ratio: 1 };

    // Only one side applying yields that side's factor.
    expect(effectiveScaleFactor(preference, 1)).toBeCloseTo(1, 5);
    expect(effectiveScaleFactor(preference, 1.5)).toBeCloseTo(1.5, 5);
    // Both applying: the larger wins, which is not 1.5 × 1.5.
    expect(effectiveScaleFactor({ baseRem: 1.25, ratio: 1 }, 1.2)).toBeCloseTo(1.3333, 3);
    // A nonsensical platform factor is ignored rather than inverted into a smaller size.
    expect(effectiveScaleFactor(preference, 0)).toBeCloseTo(1, 5);
  });
});
