/**
 * The device-local appearance preference.
 *
 * Theme and density are client preferences, not host configuration: they are
 * stored on this device and applied by setting the attributes the stylesheet
 * declares. `system` follows the platform and updates without a reload, so the
 * resolved theme is recomputed when the platform preference changes.
 */

import type { Appearance, DensitySelection, ThemeSelection } from "./view-model.js";
import {
  DEFAULT_TEXT_SCALE, readTextScale, typeScaleTokens,
  type TextScalePreference,
} from "./text-scale.js";

export type { Appearance, DensitySelection, ThemeSelection };

const STORAGE_KEY = "ohara.appearance";
const DEFAULT: Appearance = { theme: "system", density: "comfortable", textScale: DEFAULT_TEXT_SCALE };

/** Reads the saved preference, falling back to the default. */
export function readAppearance(storage: Pick<Storage, "getItem"> = localStorage): Appearance {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return {
      theme: isTheme(parsed.theme) ? parsed.theme : DEFAULT.theme,
      density: isDensity(parsed.density) ? parsed.density : DEFAULT.density,
      ...(isCustomTheme(parsed.customTheme) ? { customTheme: parsed.customTheme } : {}),
      // Clamped on the way in rather than on the way out: a stored value outside the deployment's
      // bounds should read as the value that will actually be applied.
      textScale: readTextScale(parsed.textScale),
    };
  } catch {
    return DEFAULT;
  }
}

/**
 * Whether a stored value is a theme this build can apply.
 *
 * The saved palette is re-checked rather than trusted: a preference written by an older build, or
 * edited by hand, must not reach the document as an unknown shape. A definition that no longer
 * validates is dropped and the preset takes over, which is a visible outcome rather than a
 * half-applied palette.
 */
function isCustomTheme(value: unknown): value is NonNullable<Appearance["customTheme"]> {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const tokens = record["tokens"];
  return typeof record["themeId"] === "string" && typeof record["name"] === "string"
    && typeof tokens === "object" && tokens !== null
    && Object.values(tokens as Record<string, unknown>).every((token) => typeof token === "string");
}

/** Saves the preference; applying it is the caller's step. */
export function writeAppearance(
  appearance: Appearance,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(appearance));
}

/**
 * Applies the preference to the document.
 *
 * `system` removes the attribute rather than naming a preset, so the stylesheet's
 * own `light-dark()` resolution follows the platform. Naming a preset pins it.
 */
/** The attribute surface this module needs; the DOM supplies it. */
export interface AttributeTarget {
  removeAttribute(name: string): void;
  setAttribute(name: string, value: string): void;
}

export function applyAppearance(
  appearance: Appearance,
  root: StyleTarget = (globalThis as { document?: { documentElement: StyleTarget } }).document!.documentElement,
): void {
  if (appearance.theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", appearance.theme);
  root.setAttribute("data-density", appearance.density);
  applyThemeTokens(appearance.customTheme?.tokens, root);
  applyTextScale(appearance.textScale, root);
}

/**
 * Applies the text size preference as the type-scale tokens.
 *
 * `docs/app-design-system.md` §Type scale: "Body, code and interface labels scale by the same
 * ratio, so relative hierarchy is preserved." The tokens are set together for that reason; setting
 * only `--text-base` would change body text and leave every label at its old size, which is a
 * different layout rather than a larger one.
 */
export function applyTextScale(
  preference: TextScalePreference | undefined,
  root: StyleTarget = (globalThis as { document?: { documentElement: StyleTarget } }).document!.documentElement,
): void {
  const style = root.style;
  if (style === undefined) return;
  const tokens = typeScaleTokens(preference ?? DEFAULT_TEXT_SCALE);
  for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
}

/**
 * The element surface a custom palette is applied to.
 *
 * `style` is optional because the attribute surface and the declaration surface are not always
 * the same object in a caller's hands — a test's stand-in may implement only attributes — and a
 * theme that cannot be declared is a no-op rather than a crash that leaves the shell unrendered.
 */
export interface StyleTarget extends AttributeTarget {
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}

/**
 * The palette tokens are set on, in the order they are cleared.
 *
 * A fixed list rather than whatever the previous theme happened to declare: a theme that set a
 * token the next one does not would otherwise leave that colour behind, and the palette would be
 * a mixture of two themes neither of which the reader chose.
 */
const APPLIED_TOKENS = [
  "--color-canvas", "--color-surface", "--color-surface-raised", "--color-border",
  "--color-border-strong", "--color-text", "--color-text-muted", "--color-accent",
  "--color-accent-contrast", "--color-focus", "--color-danger", "--color-warning", "--color-success",
] as const;

/**
 * Applies a custom theme's resolved palette, or clears it.
 *
 * `docs/app-design-system.md` §Themes: a theme "is a named set of token values, not a code path".
 * So applying one sets the custom properties the stylesheet already consumes; it adds no rule and
 * does not replace the stylesheet, and every component reads the same token either way.
 *
 * The declarations sit on the document element so they override `@theme`. Every managed token is
 * removed first, including ones the incoming theme leaves unset: a preset selected after a custom
 * theme must not keep the custom colour, and a state class cannot help here because these are
 * inline declarations.
 */
export function applyThemeTokens(
  tokens: Record<string, string> | undefined,
  root: StyleTarget = (globalThis as { document?: { documentElement: StyleTarget } }).document!.documentElement,
): void {
  const style = root.style;
  if (style === undefined) return;
  for (const name of APPLIED_TOKENS) style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens ?? {})) style.setProperty(name, value);
}

/**
 * Publishes the scenario's logical time on the document.
 *
 * `docs/testing/agent-scenario-generator.md` §Developer surface and trace has a golden
 * screenshot pin logical time; a capture can only read what the document carries, so
 * the shell states it here instead of leaving a capture to record its absence. With no
 * scenario running, the attribute is removed rather than set to a placeholder: a marker
 * would let a baseline compare equal while pinning nothing.
 */
export function applyLogicalTime(
  logicalTime: string | undefined,
  root: AttributeTarget = (globalThis as { document?: { documentElement: AttributeTarget } }).document!.documentElement,
): void {
  if (logicalTime === undefined) root.removeAttribute("data-logical-time");
  else root.setAttribute("data-logical-time", logicalTime);
}

function isTheme(value: unknown): value is ThemeSelection {
  return value === "system" || value === "warm-paper" || value === "deep-charcoal";
}

function isDensity(value: unknown): value is DensitySelection {
  return value === "comfortable" || value === "compact";
}
