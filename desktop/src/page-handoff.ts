/**
 * Moving a page from one native window to another.
 *
 * `docs/desktop-app.md` §Windows and layout: "A page moved between windows is handed off
 * atomically: the destination receives the page state before the source removes it, and the move
 * does not re-send a control action."
 *
 * Order is the whole rule. Remove-then-deliver leaves the page in neither window when delivery
 * fails, so the user loses a page they were looking at; and a move that replayed the page's state
 * through the normal dispatch path would submit a request the user typed once. Both are avoided
 * by doing the two operations in one order and doing nothing else.
 */

/** The part of a page a handoff carries. */
export interface HandedOffPage {
  pageId: string;
  kind: string;
  /** The page's own state, by value: the destination may be a different renderer process. */
  viewState: unknown;
}

export interface HandOffInput {
  page: HandedOffPage;
  source: { remove(pageId: string): Promise<void> };
  destination: { receive(page: HandedOffPage): Promise<void> };
  /**
   * Present only so its absence can be asserted.
   *
   * A handoff that took the ability to re-send an action would be one edit away from using it,
   * and the contract's rule is that moving a page is not the place an action runs.
   */
  resendAction?(action: string): Promise<void>;
}

/**
 * Hands `page` to `destination`, then removes it from `source`.
 *
 * Delivery failure stops before the removal, so the page stays where the user can see it. A
 * removal failure is thrown after delivery, so the caller learns the page now exists twice; that
 * is recoverable and readable, whereas announcing nothing would leave two windows holding one
 * page with no explanation.
 */
export async function handOffPage(input: HandOffInput): Promise<void> {
  await input.destination.receive(input.page);
  await input.source.remove(input.page.pageId);
}
