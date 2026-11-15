/**
 * The element a modal should return focus to.
 *
 * `document.activeElement` is typed as `Element | null`, while the focus-return
 * rule needs something it can call `focus()` on, so every dialog that read the
 * property itself repeated the same narrowing — and a caller that wrote `null`
 * unconditionally would still compile. The narrowing lives here instead, in the
 * render layer where the DOM types are in scope; the rule module stays free of
 * them so it can be checked without a document.
 */

import type { Focusable } from "./dialog-focus.ts";

/** What had focus when a dialog opened, or nothing if the page held none. */
export function focusReturnTarget(): Focusable | null {
  const active: Element | null = document.activeElement;
  return active instanceof HTMLElement ? active : null;
}
