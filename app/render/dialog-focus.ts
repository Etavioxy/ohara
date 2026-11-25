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

/**
 * Whether a dialog's own `close` event is the reader closing it.
 *
 * `close()` sets `open` to false synchronously and dispatches the `close` event as a later task. A
 * shell that closes a dialog and reopens it within the same task — Escape followed by the palette
 * chord, which is exactly what a reader does — therefore sees the reopen first and the close event
 * second. That event belongs to the earlier close: the dialog is open again, and treating such an
 * event as the reader's close clears the flag that just opened it, so the dialog shuts between being
 * opened and the act it was opened for.
 *
 * A dialog that has not mounted cannot be the source of an event, so nothing has outlived anything; the
 * answer for it is "closed", because there is no element to keep open and a caller told otherwise would
 * wait for a close that cannot arrive.
 *
 * What this answers is whether the dialog is closed now, which is the observable fact the event is
 * attributed by — not who closed it. A `close` a caller issued itself (`syncModal` above, when the
 * visibility says so) lands here exactly like the reader's Escape, and it should: in both cases the
 * dialog is closed and the caller's open flag is the thing that agrees with it.
 */
export function closedOnItsOwn(dialog: { readonly open: boolean } | undefined): boolean {
  return dialog === undefined || !dialog.open;
}
