/**
 * The focus return a native dialog owes its opener.
 *
 * `docs/app-design-system.md` §Accessibility: "Focus is never trapped outside a
 * modal, and a modal returns focus to its opener." The platform does not do this:
 * `showModal` moves focus into the dialog, and `close` leaves it on the document
 * body, so the next Tab starts from the top of the page. More than one dialog in
 * this shell owes the same thing, and a copy per dialog is a place for one of them
 * to forget it.
 *
 * The element to return to is passed in rather than read from `document`: the
 * caller is the only place that knows what had focus at the moment the dialog
 * opened, and a module that reaches for a global cannot be checked without one.
 */

/** The part of an element this rule needs. */
export interface Focusable {
  focus(): void;
}

/** The part of a dialog this rule needs. */
export interface ModalDialog {
  readonly open: boolean;
  showModal(): void;
  close(): void;
}

export interface DialogFocusReturn {
  /**
   * Remembers what had focus and opens the modal.
   *
   * The element is captured before `showModal` moves focus into the dialog, which
   * is why it is an argument rather than something read afterwards.
   */
  open(dialog: ModalDialog, hadFocus: Focusable | null): void;
  /**
   * Returns focus to the opener, once.
   *
   * Called from the dialog's own `close` event, which fires for the Close button,
   * for Escape and for a programmatic close alike. The second close of one dialog
   * returns nothing, so a stale element does not take focus back.
   */
  restore(): void;
}

/** Creates the focus-return rule for one dialog instance. */
export function dialogFocusReturn(): DialogFocusReturn {
  let opener: Focusable | null = null;
  return {
    open(dialog, hadFocus) {
      opener = hadFocus;
      dialog.showModal();
    },
    restore() {
      const previous = opener;
      opener = null;
      previous?.focus();
    },
  };
}

/**
 * Opens and closes a modal as its visibility changes, returning focus afterwards.
 *
 * Both dialogs repeat the same three steps — call `showModal` on the way in, call
 * `close` on the way out, and let the dialog's own `close` event give focus back —
 * and a copy per dialog is a place for one of them to forget the third. This
 * holds the two calls; the component still owns its markup and its own reaction
 * to being closed.
 */
export function syncModal(
  focus: DialogFocusReturn,
  dialog: ModalDialog | undefined,
  visibility: { open: boolean; hadFocus: Focusable | null },
): void {
  if (dialog === undefined) return;
  if (visibility.open && !dialog.open) focus.open(dialog, visibility.hadFocus);
  if (!visibility.open && dialog.open) dialog.close();
}

