/**
 * Placing a restored window on a display that exists now.
 *
 * `docs/desktop-app.md` §Windows and layout: "Restored bounds are clamped to a currently
 * attached display; a window whose saved display is gone opens on the primary display at its
 * default size."
 *
 * Geometry, not Electron: `screen` is passed in so the rule can be tested against displays that
 * are not the ones this machine happens to have attached — a laptop with one screen cannot
 * otherwise exercise the case that costs a user their window.
 */

export interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Display {
  id: string;
  /** The area available to windows, excluding a menu bar or dock. */
  workArea: Rectangle;
}

export interface ClampInput {
  displays: readonly Display[];
  primaryDisplayId: string;
  /** Used only when the saved display is gone. */
  defaultSize?: { width: number; height: number };
}

/**
 * Whether a window at `bounds` overlaps the display's work area at all.
 *
 * Overlap rather than containment: a window whose origin is on the display but whose edge hangs
 * over is still grabbable, and moving it would move a window the user deliberately placed at the
 * edge. The case that has to be fixed is the one with nothing to grab.
 */
function overlaps(bounds: Rectangle, display: Display): boolean {
  const area = display.workArea;
  return (
    bounds.x < area.x + area.width &&
    bounds.x + bounds.width > area.x &&
    bounds.y < area.y + area.height &&
    bounds.y + bounds.height > area.y
  );
}

/** The display a saved window belongs to, or the best available substitute. */
function targetDisplay(bounds: Rectangle, input: ClampInput): Display {
  const attached = input.displays.find((display) => overlaps(bounds, display));
  if (attached !== undefined) return attached;
  return input.displays.find((display) => display.id === input.primaryDisplayId) ?? input.displays[0]!;
}

/**
 * Returns bounds a window can actually be placed at.
 *
 * Three cases, in the contract's terms:
 *
 * - the saved bounds overlap an attached display: returned as they are, because a partly
 *   off-screen window is still reachable and moving it would undo a deliberate placement;
 * - the saved display is gone and a default size is known: the default size, placed on the
 *   primary display — "opens on the primary display at its default size", not the saved size
 *   clamped onto it, which would be a different window;
 * - the saved display is gone and no default is known: the saved bounds clamped into the
 *   primary's work area, so the window is at least on a screen the user can see.
 *
 * `displays` being empty would leave nowhere to place a window, so the saved bounds come back
 * unchanged; a caller with no displays has nothing better to offer and inventing coordinates
 * would hide that.
 */
export function clampBounds(bounds: Rectangle, input: ClampInput): Rectangle {
  if (input.displays.length === 0) return bounds;
  const target = targetDisplay(bounds, input);
  const area = target.workArea;
  const overlapsAttached = input.displays.some((display) => overlaps(bounds, display));

  if (overlapsAttached) {
    // Reachable already: the window has an edge on a display the user can grab. Only a window
    // larger than that display is adjusted, because its far edge is out of reach.
    return {
      x: bounds.x,
      y: bounds.y,
      width: Math.min(bounds.width, area.width),
      height: Math.min(bounds.height, area.height),
    };
  }

  if (input.defaultSize !== undefined) {
    const width = Math.min(input.defaultSize.width, area.width);
    const height = Math.min(input.defaultSize.height, area.height);
    return {
      width,
      height,
      x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
      y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
    };
  }

  // No saved display and no default size: keep the saved bounds but bring them onto the display,
  // capping the size first so the far edge cannot stay out of reach.
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
    width,
    height,
  };
}
