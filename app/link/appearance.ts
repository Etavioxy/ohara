/**
 * The device-local appearance preference.
 *
 * Theme and density are client preferences, not host configuration: they are
 * stored on this device and applied by setting the attributes the stylesheet
 * declares. `system` follows the platform and updates without a reload, so the
 * resolved theme is recomputed when the platform preference changes.
 */

import type { Appearance, DensitySelection, ThemeSelection } from "./view-model.js";

export type { Appearance, DensitySelection, ThemeSelection };

const STORAGE_KEY = "ohara.appearance";
const DEFAULT: Appearance = { theme: "system", density: "comfortable" };

/** Reads the saved preference, falling back to the default. */
export function readAppearance(storage: Pick<Storage, "getItem"> = localStorage): Appearance {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return {
      theme: isTheme(parsed.theme) ? parsed.theme : DEFAULT.theme,
      density: isDensity(parsed.density) ? parsed.density : DEFAULT.density,
    };
  } catch {
    return DEFAULT;
  }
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
  root: AttributeTarget = (globalThis as { document?: { documentElement: AttributeTarget } }).document!.documentElement,
): void {
  if (appearance.theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", appearance.theme);
  root.setAttribute("data-density", appearance.density);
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
