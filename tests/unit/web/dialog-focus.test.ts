import { describe, expect, it } from "vitest";
import { dialogFocusReturn, syncModal, type ModalDialog } from "../../../app/render/dialog-focus.js";

/**
 * `docs/app-design-system.md` §Accessibility: "Focus is never trapped outside a
 * modal, and a modal returns focus to its opener."
 *
 * The platform does not do this: `showModal` moves focus into the dialog, and
 * `close` leaves it on the document body, so the next Tab starts from the top of
 * the page. The rule is stated once and read by every dialog, because a copy per
 * dialog is a place for one of them to forget it.
 */
function dialog(): ModalDialog & { opened: number } {
  const element = {
    open: false,
    opened: 0,
    showModal() {
      element.open = true;
      element.opened += 1;
    },
    close() {
      element.open = false;
    },
  };
  return element;
}

describe("focus return for a modal", () => {
  it("gives focus back to the element that opened it", () => {
    const focused: string[] = [];
    const rule = dialogFocusReturn();
    const modal = dialog();

    rule.open(modal, { focus: () => focused.push("opener") });
    expect(modal.opened, "the dialog was not opened").toBe(1);

    rule.restore();

    expect(focused).toEqual(["opener"]);
  });

  it("does nothing when nothing had focus, and is ready for the next open", () => {
    // A modal can be opened from a programmatic state with no focused element —
    // a keyboard command that arrived while focus was on the document. The rule
    // still opens it; what it must not do is keep a stale "nothing" that
    // swallows the next real opener.
    const focused: string[] = [];
    const rule = dialogFocusReturn();
    const first = dialog();
    rule.open(first, null);

    expect(first.opened, "the dialog did not open").toBe(1);

    rule.restore();
    rule.open(dialog(), { focus: () => focused.push("second") });
    rule.restore();

    expect(focused).toEqual(["second"]);
  });

  it("returns focus once, so a second close does not steal it back", () => {
    // `close` fires for the Close button, for Escape and for a programmatic close;
    // the second event of one dialog must not re-focus an element the reader has
    // since moved away from.
    const focused: string[] = [];
    const rule = dialogFocusReturn();
    rule.open(dialog(), { focus: () => focused.push("opener") });

    rule.restore();
    rule.restore();

    expect(focused).toEqual(["opener"]);
  });

  it("returns focus to the opener of the most recent open", () => {
    const focused: string[] = [];
    const rule = dialogFocusReturn();

    rule.open(dialog(), { focus: () => focused.push("first") });
    rule.open(dialog(), { focus: () => focused.push("second") });
    rule.restore();

    expect(focused).toEqual(["second"]);
  });
});

/**
 * The three steps every modal repeats: open it when it becomes visible, close it
 * when it stops being visible, and let the dialog's own `close` event return the
 * focus. The third step is the one a second copy forgets, so the first two are
 * stated once and the third is a single call at the one place that hears the
 * event.
 */
describe("keeping a modal in step with its visibility", () => {
  function tracked(): ModalDialog & { open: boolean; opened: number; closed: number } {
    const element = {
      open: false,
      opened: 0,
      closed: 0,
      showModal() {
        element.open = true;
        element.opened += 1;
      },
      close() {
        element.open = false;
        element.closed += 1;
      },
    };
    return element;
  }

  it("opens the dialog when it becomes visible and closes it when it stops", () => {
    const rule = dialogFocusReturn();
    const modal = tracked();

    syncModal(rule, modal, true, { focus: () => undefined });
    syncModal(rule, modal, false, null);

    expect(modal.opened).toBe(1);
    expect(modal.closed).toBe(1);
  });

  it("does nothing when the dialog is already in the state asked for", () => {
    // The effect runs on every reactive read, so a call that re-opened an open
    // dialog would stack modal layers.
    const rule = dialogFocusReturn();
    const modal = tracked();

    syncModal(rule, modal, true, { focus: () => undefined });
    syncModal(rule, modal, true, { focus: () => undefined });
    syncModal(rule, modal, false, null);
    syncModal(rule, modal, false, null);

    expect(modal.opened).toBe(1);
    expect(modal.closed).toBe(1);
  });

  it("does nothing while the dialog has not mounted, and opens it once it has", () => {
    // The effect that calls this runs from the component's first render, which is
    // before the dialog element is bound. Swallowing that step silently and then
    // never opening is the failure this rules out: the same rule opens the dialog
    // as soon as the element arrives.
    const rule = dialogFocusReturn();
    const modal = tracked();

    syncModal(rule, undefined, true, null);
    expect(modal.opened, "a dialog that had not mounted was opened").toBe(0);

    syncModal(rule, modal, true, null);
    expect(modal.opened, "the dialog did not open once it mounted").toBe(1);
  });
});
