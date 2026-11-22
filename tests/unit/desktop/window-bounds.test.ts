import { describe, expect, it } from "vitest";
import { clampBounds } from "../../../desktop/src/window-bounds.js";

/**
 * `docs/desktop-app.md` §Windows and layout: "Restored bounds are clamped to a currently
 * attached display; a window whose saved display is gone opens on the primary display at its
 * default size."
 *
 * A window restored onto a display that is no longer attached is not merely inconvenient: it is
 * unreachable, because the coordinates that would move it are outside every screen and the
 * user cannot grab an edge they cannot see.
 */
describe("clampBounds", () => {
  const primary = { id: "display-1", workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const secondary = { id: "display-2", workArea: { x: 1920, y: 0, width: 2560, height: 1440 } };

  it("keeps bounds that are already on an attached display", () => {
    const saved = { x: 100, y: 100, width: 1200, height: 800 };

    expect(clampBounds(saved, { displays: [primary], primaryDisplayId: "display-1" })).toEqual(saved);
  });

  it("keeps bounds on a secondary display", () => {
    // The saved display may be any attached one, not only the primary.
    const saved = { x: 2000, y: 100, width: 1200, height: 800 };

    expect(clampBounds(saved, { displays: [primary, secondary], primaryDisplayId: "display-1" })).toEqual(saved);
  });

  it("moves bounds from a display that is gone onto the primary", () => {
    // The window was on a display that has since been unplugged, so its origin is outside every
    // attached work area.
    const saved = { x: 2000, y: 100, width: 1200, height: 800 };
    const clamped = clampBounds(saved, { displays: [primary], primaryDisplayId: "display-1" });

    expect(clamped.x).toBeLessThan(primary.workArea.width);
    expect(clamped.x).toBeGreaterThanOrEqual(primary.workArea.x);
    expect(clamped.y).toBeGreaterThanOrEqual(primary.workArea.y);
  });

  it("shrinks bounds larger than the display they land on", () => {
    // A window restored from a 4K display onto a laptop screen would otherwise be wider than
    // the screen, putting its right edge — and whatever is anchored there — out of reach.
    const saved = { x: 0, y: 0, width: 3000, height: 2000 };
    const clamped = clampBounds(saved, { displays: [primary], primaryDisplayId: "display-1" });

    expect(clamped.width).toBeLessThanOrEqual(primary.workArea.width);
    expect(clamped.height).toBeLessThanOrEqual(primary.workArea.height);
  });

  it("uses the default size when the saved display is gone", () => {
    // "a window whose saved display is gone opens on the primary display at its default size" —
    // not at the saved size clamped, which would be a different window from the one the
    // contract describes.
    const saved = { x: 5000, y: 5000, width: 800, height: 600 };
    const clamped = clampBounds(saved, {
      displays: [primary],
      primaryDisplayId: "display-1",
      defaultSize: { width: 1200, height: 800 },
    });

    expect(clamped).toEqual({ width: 1200, height: 800, x: expect.any(Number), y: expect.any(Number) });
  });

  it("keeps a partly visible window reachable rather than moving it", () => {
    // A window whose origin is on a display but whose edge hangs over is still grabbable; moving
    // it would move a window the user deliberately placed at the edge.
    const saved = { x: 1700, y: 100, width: 1200, height: 800 };
    const clamped = clampBounds(saved, { displays: [primary], primaryDisplayId: "display-1" });

    expect(clamped.x).toBe(1700);
  });

  it("falls back to the first display when the primary is not in the list", () => {
    // The caller may pass a list captured before the primary changed; answering with nothing
    // would leave the window unplaced.
    const clamped = clampBounds(
      { x: 9999, y: 9999, width: 800, height: 600 },
      { displays: [secondary], primaryDisplayId: "display-gone" },
    );

    expect(clamped.x).toBeGreaterThanOrEqual(secondary.workArea.x);
  });
});
