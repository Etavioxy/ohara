import { describe, expect, it } from "vitest";
import { acceptOpenView } from "../../../desktop/src/open-view.js";

/**
 * `docs/desktop-app.md` §Preload capabilities: "`ViewIntent` and `OpenPlacement` are the types
 * owned by [app-workspace](app-workspace.md); the bridge does not define a second view model, and
 * `openView` accepts the same intent the web build dispatches."
 *
 * A second view model is how the two builds drift: the bridge grows its own `open` shape, the web
 * build gains a tab kind the bridge cannot carry, and the difference is discovered when a
 * workspace window refuses to show something the web build shows.
 */
describe("acceptOpenView", () => {
  it("accepts the intent the web build dispatches", () => {
    // The shape is `app-workspace.md`'s `{ kind: "open"; view }` arm, passed through unchanged.
    const intent = { kind: "open" as const, view: { kind: "run" as const, recordRef: "ohara://run/1" } };

    expect(acceptOpenView(intent)).toEqual(intent);
  });

  it("accepts a placement the web build dispatches", () => {
    // `ViewIntent`'s open arm is intersected with `OpenViewPlacement`, so a placement travels
    // with the intent rather than being a bridge-only option.
    const intent = {
      kind: "open" as const,
      view: { kind: "run" as const, recordRef: "ohara://run/1" },
      placement: { kind: "new-window" as const },
    };

    expect(acceptOpenView(intent)).toEqual(intent);
  });

  it("refuses an intent that is not an open", () => {
    // The bridge's operation is named `openView`; carrying a `close` through it would apply a
    // layout operation from the native side, which the renderer owns.
    expect(() => acceptOpenView({ kind: "close", viewId: "view-1" })).toThrow(/open/);
  });

  it("refuses an open with no view", () => {
    expect(() => acceptOpenView({ kind: "open" })).toThrow(/view/);
  });

  it("refuses an open whose view names no kind", () => {
    // A view descriptor is identified by its kind; one without it is a tab the window cannot
    // render and cannot look up.
    expect(() => acceptOpenView({ kind: "open", view: { recordRef: "ohara://run/1" } })).toThrow(/kind/);
  });

  it("passes the view through without adding fields", () => {
    // "the bridge does not define a second view model": adding a field here is how one starts.
    const intent = { kind: "open" as const, view: { kind: "probe" as const, recordRef: "ohara://probe/9" } };
    const accepted = acceptOpenView(intent);

    expect(Object.keys(accepted)).toEqual(["kind", "view"]);
    expect(Object.keys(accepted.view)).toEqual(["kind", "recordRef"]);
  });
});
