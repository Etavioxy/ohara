import { describe, expect, it } from "vitest";
import { closedOnItsOwn, dialogFocusReturn, syncModal, type ModalDialog } from "../../../app/render/dialog-focus.js";

/**
 * `docs/app-design-system.md` §Accessibility: "Focus is never trapped outside a
 * modal, and a modal returns focus to its opener."
 *
 * The platform does not do this: `showModal` moves focus into the dialog, and
 * `close` leaves it on the document body, so the next Tab starts from the top of
 * the page. The rule is stated once and read by every dialog, because a copy per
 * dialog is a place for one of them to forget it.
 */
/** One modal double: a dialog records how often it was opened and closed. */
function createModal(): ModalDialog & { opened: number; closed: number } {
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

describe("focus return for a modal", () => {
  it("gives focus back to the element that opened it", () => {
    const focused: string[] = [];
    const rule = dialogFocusReturn();
    const dialog = createModal();

    rule.open(dialog, { focus: () => focused.push("opener") });
    expect(dialog.opened, "the dialog was not opened").toBe(1);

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
    const first = createModal();
    rule.open(first, null);

    expect(first.opened, "the dialog did not open").toBe(1);

    rule.restore();
    rule.open(createModal(), { focus: () => focused.push("second") });
    rule.restore();

    expect(focused).toEqual(["second"]);
  });

  it("returns focus once, so a second close does not steal it back", () => {
    // `close` fires for the Close button, for Escape and for a programmatic close;
    // the second event of one dialog must not re-focus an element the reader has
    // since moved away from.
    const focused: string[] = [];
    const rule = dialogFocusReturn();
    rule.open(createModal(), { focus: () => focused.push("opener") });

    rule.restore();
    rule.restore();

    expect(focused).toEqual(["opener"]);
  });

  it("returns focus to the opener of the most recent open", () => {
    const focused: string[] = [];
    const rule = dialogFocusReturn();

    rule.open(createModal(), { focus: () => focused.push("first") });
    rule.open(createModal(), { focus: () => focused.push("second") });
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
  it("opens the dialog when it becomes visible and closes it when it stops", () => {
    const rule = dialogFocusReturn();
    const dialog = createModal();

    syncModal(rule, dialog, { open: true, hadFocus: { focus: () => undefined } });
    syncModal(rule, dialog, { open: false, hadFocus: null });

    expect(dialog.opened).toBe(1);
    expect(dialog.closed).toBe(1);
  });

  it("does nothing when the dialog is already in the state asked for", () => {
    // The effect runs on every reactive read, so a call that re-opened an open
    // dialog would stack modal layers.
    const rule = dialogFocusReturn();
    const dialog = createModal();

    syncModal(rule, dialog, { open: true, hadFocus: { focus: () => undefined } });
    syncModal(rule, dialog, { open: true, hadFocus: { focus: () => undefined } });
    syncModal(rule, dialog, { open: false, hadFocus: null });
    syncModal(rule, dialog, { open: false, hadFocus: null });

    expect(dialog.opened).toBe(1);
    expect(dialog.closed).toBe(1);
  });

  it("does nothing while the dialog has not mounted, and opens it once it has", () => {
    // The effect that calls this runs from the component's first render, which is
    // before the dialog element is bound. Swallowing that step silently and then
    // never opening is the failure this rules out: the same rule opens the dialog
    // as soon as the element arrives.
    const rule = dialogFocusReturn();
    const dialog = createModal();

    // Nothing was passed, so nothing can have been opened; the claim is about
    // what the same rule does with the element once it exists.
    syncModal(rule, undefined, { open: true, hadFocus: null });

    syncModal(rule, dialog, { open: true, hadFocus: null });
    expect(dialog.opened, "the dialog did not open once it mounted").toBe(1);
  });
});

/**
 * A close event can arrive after the dialog has been reopened.
 *
 * `HTMLDialogElement.close()` sets `open` to false synchronously but dispatches the `close` event as a
 * later task, so a caller that closes and reopens within one task sees the reopen first and the close
 * event second. The event belongs to the earlier close, and a handler that treats it as the reader
 * closing the dialog closes what was just opened.
 *
 * The double below reproduces that ordering rather than flipping a flag: it queues the event, as the
 * platform does, so a test can dispatch it after the reopen and read what the rule says about it.
 */
function createQueuedModal(): ModalDialog & {
  onClose?: () => void;
  dispatchQueuedClose(): void;
  queued(): number;
} {
  const element = {
    open: false,
    queuedCloses: [] as (() => void)[],
    showModal() {
      element.open = true;
    },
    close() {
      element.open = false;
      // The platform's ordering, not a simplification: the event is a later task.
      element.queuedCloses.push(() => {
        element.onClose?.();
      });
    },
    onClose: undefined as (() => void) | undefined,
    dispatchQueuedClose() {
      const next = element.queuedCloses.shift();
      next?.();
    },
    queued() {
      return element.queuedCloses.length;
    },
  };
  return element;
}

describe("a close event that outlived its close", () => {
  it("is not the reader's close when the dialog was reopened before the event arrived", () => {
    const dialog = createQueuedModal();
    let readerClosed = 0;
    dialog.onClose = () => {
      if (closedOnItsOwn(dialog)) readerClosed += 1;
    };

    // Escape closes it, the stagger closes the queued event…
    dialog.showModal();
    dialog.close();
    // …and the next chord reopens it before that event runs.
    dialog.showModal();
    dialog.dispatchQueuedClose();

    expect(readerClosed, "a close event from the previous close was taken as the reader's").toBe(0);
    expect(dialog.queued()).toBe(0);
  });

  it("is the reader's close when the dialog stayed closed", () => {
    const dialog = createQueuedModal();
    let readerClosed = 0;
    dialog.onClose = () => {
      if (closedOnItsOwn(dialog)) readerClosed += 1;
    };

    dialog.showModal();
    dialog.close();
    dialog.dispatchQueuedClose();

    expect(readerClosed).toBe(1);
  });

  it("does not answer for a dialog that has not mounted", () => {
    // The event can only come from an element, so there is nothing to attribute it to and the caller's own
    // state is the only account of it. There is no browser to drive here — a queued close cannot arrive
    // for an element that does not exist — so what is stated is the reading the callers depend on.
    expect(closedOnItsOwn(undefined)).toBe(true);
  });
});
