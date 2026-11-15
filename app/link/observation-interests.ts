/**
 * Tracks which workspace views read each run.
 *
 * The workspace owns view lifetimes; this module turns changes to those
 * lifetimes into attachment effects. A connection names one run, so the runs
 * with readers form a stack: the attachment belongs to the run at its top, and
 * closing the view that put it there returns the connection to the run beneath.
 * A run with several readers is a single attachment, and closing a duplicate
 * never detaches its siblings.
 */

export type RunObservationAttachmentEffect =
  | { kind: "attach"; runId: string }
  | { kind: "detach"; runId: string };

/** One reader's claim on an execution: whether it is observing it. */
export interface SelectionFrame {
  executionId: string;
  presentationInterest: boolean;
}

/** Tracks one reader's claim so a move can withdraw what it left behind. */
export class ReaderSelection {
  #selectedExecutionId: string | undefined;
  /**
   * Whether the reader withdrew interest in its selection.
   *
   * A withdrawal is not the absence of a selection, even though neither names an
   * execution to observe: the reader that withdrew has said something, and a
   * snapshot arriving must not silently overrule it by claiming the default
   * again. Only the reader's own next claim clears this.
   */
  #withdrawn = false;

  /**
   * Records that the reader now reads `executionId`, returning the frames that
   * state the move.
   *
   * The frames are the whole transition, not just the new claim: a reader that
   * moved left an execution it was observing, and nothing else would withdraw
   * that interest.
   */
  observe(executionId: string): SelectionFrame[] {
    const frames = selectionFrames(this.#selectedExecutionId, executionId);
    this.#selectedExecutionId = executionId;
    this.#withdrawn = false;
    return frames;
  }

  /**
   * Claims the execution an attachment lands on when the reader has said nothing.
   *
   * Opening a run *is* looking at it: the run's main execution is what the
   * workspace displays, so a reader that never clicked anything is still
   * observing something. Without this claim no presentation would have a
   * recipient until the reader happened to select.
   *
   * A reader that already said what it reads keeps that answer: an attachment
   * landing is not a reason to move the reader off the execution it chose, and a
   * reader that withdrew is in the middle of saying it is not watching — a
   * reattach is not a reason to put it back either.
   */
  observeDefault(executionId: string): SelectionFrame[] {
    if (this.#selectedExecutionId !== undefined || this.#withdrawn) return [];
    return this.observe(executionId);
  }

  /** The execution this reader is reading, if it has said. */
  selected(): string | undefined {
    return this.#selectedExecutionId;
  }

  /**
   * Stops observing the selection without moving off it.
   *
   * The connection holds one selection, and interest is the flag that qualifies
   * it, so ending interest is not the same as clearing the selection: there is no
   * frame that says "no selection", but there is one that says the reader holds
   * this selection and is not watching it. Sending nothing would leave the host
   * still addressing presentations to a reader that stopped reading, which is the
   * one thing the flag exists to prevent.
   *
   * Returns no frame when the reader had said nothing: there is no interest to
   * withdraw, and naming an execution it never claimed would be a claim.
   */
  withdraw(): SelectionFrame[] {
    const selected = this.#selectedExecutionId;
    this.#selectedExecutionId = undefined;
    if (selected === undefined) return [];
    this.#withdrawn = true;
    return [{ executionId: selected, presentationInterest: false }];
  }

  /** Forgets the selection, so a later claim does not withdraw an interest it does not hold. */
  forget(): void {
    this.#selectedExecutionId = undefined;
    this.#withdrawn = false;
  }
}

/**
 * The frames a reader must send when it starts reading another execution.
 *
 * A connection holds one selection, and interest qualifies that selection rather
 * than standing on its own: claiming the new execution is what ends interest in
 * the old one. Naming the old execution to withdraw would do the opposite — a
 * `select` says what the reader is reading — so the reader would end up recorded
 * as reading the execution it just left.
 */
export function selectionFrames(
  previouslySelected: string | undefined,
  selected: string,
): SelectionFrame[] {
  if (previouslySelected === selected) return [];
  return [{ executionId: selected, presentationInterest: true }];
}

export class RunObservationInterestTracker {
  readonly #runByView = new Map<string, string>();
  readonly #viewsByRun = new Map<string, Set<string>>();
  /**
   * Runs with readers, oldest first.
   *
   * A connection names one run, so the most recently read run is the one it
   * holds. Keeping the order is what makes closing the view that moved the
   * connection restore the run its siblings still read.
   */
  readonly #readingOrder: string[] = [];

  /** Retains a view's interest, returning only transitions the transport must apply. */
  retain(viewId: string, runId: string): RunObservationAttachmentEffect[] {
    if (this.#runByView.get(viewId) === runId) return [];

    const effects = this.release(viewId);
    let views = this.#viewsByRun.get(runId);
    if (views === undefined) {
      views = new Set();
      this.#viewsByRun.set(runId, views);
    }
    views.add(viewId);
    this.#runByView.set(viewId, runId);
    effects.push(...this.#moveTo(runId));
    return effects;
  }

  /** Releases one view and detaches only when no sibling still reads the run. */
  release(viewId: string): RunObservationAttachmentEffect[] {
    const runId = this.#runByView.get(viewId);
    if (runId === undefined) return [];

    this.#runByView.delete(viewId);
    const views = this.#viewsByRun.get(runId)!;
    views.delete(viewId);
    if (views.size > 0) return [];
    this.#viewsByRun.delete(runId);
    // The run this view was reading left the stack, so the connection belongs to
    // whatever is beneath it. Detaching outright would close a subscription a
    // sibling view is still reading.
    const held = this.#readingOrder.at(-1) === runId;
    this.#readingOrder.splice(this.#readingOrder.indexOf(runId), 1);
    const beneath = this.#readingOrder.at(-1);
    if (beneath === undefined) return [{ kind: "detach", runId }];
    return held
      ? [{ kind: "detach", runId }, { kind: "attach", runId: beneath }]
      : [];
  }

  /** Makes `runId` the run the connection holds, moving it only when it holds another. */
  #moveTo(runId: string): RunObservationAttachmentEffect[] {
    const previous = this.#readingOrder.at(-1);
    if (previous === runId) return [];
    // A run read for the first time has no position to remove. Splicing an index
    // that is not there would drop the last element instead, so the check is
    // stated rather than left to `splice`'s handling of -1.
    const existing = this.#readingOrder.indexOf(runId);
    if (existing !== -1) this.#readingOrder.splice(existing, 1);
    this.#readingOrder.push(runId);
    return previous === undefined
      ? [{ kind: "attach", runId }]
      : [{ kind: "detach", runId: previous }, { kind: "attach", runId }];
  }
}
