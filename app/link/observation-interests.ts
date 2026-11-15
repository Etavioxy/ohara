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

/**
 * What one connection has told the host about what it reads.
 *
 * `docs/run-observation-attachment.md`: "A connection holds one selection and
 * the interest qualifies it." The selection and the interest are therefore two
 * parts of one statement, not two independent facts: the connection still holds
 * a selection after the reader stops watching it, and reporting "nothing" is not
 * a frame the protocol has.
 */
export interface SelectionStatement {
  executionId: string;
  observing: boolean;
}

/** Tracks one reader's claim so a move can withdraw what it left behind. */
export class ReaderSelection {
  /**
   * What the connection last told the host.
   *
   * Kept as one value rather than a selection plus a flag, because the two are
   * always stated together and a reader that withdrew still holds a selection:
   * `selected()` reports nothing to read, while the statement keeps naming the
   * execution the host has this reader's interest against.
   */
  #statement: SelectionStatement | undefined;

  /**
   * Records that the reader now reads `executionId`, returning the frames that
   * state the move.
   *
   * The frames are the whole transition, not just the new claim: a reader that
   * moved left an execution it was observing, and nothing else would withdraw
   * that interest.
   */
  observe(executionId: string): SelectionFrame[] {
    const frames = selectionFrames(this.#statement, { executionId, observing: true });
    this.#statement = { executionId, observing: true };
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
   * A connection that has already stated a selection keeps it. That covers both
   * directions: an attachment landing is not a reason to move the reader off the
   * execution it chose, and a reader that withdrew has said something too, so a
   * reattach is not a reason to put it back.
   */
  observeDefault(executionId: string): SelectionFrame[] {
    if (this.#statement !== undefined) return [];
    return this.observe(executionId);
  }

  /** The execution this reader is reading, if it is reading one. */
  selected(): string | undefined {
    return this.#statement?.observing === true ? this.#statement.executionId : undefined;
  }

  /**
   * The execution the connection holds, whether or not the reader is watching it.
   *
   * `presentationInterest` qualifies the selection; it does not replace it. A
   * reader that stopped observing still holds the execution it was reading, and
   * that is what a control acts on: falling back to the run's main execution
   * after Escape would make stopping the execution the reader was looking at
   * stop a different one.
   */
  heldSelection(): string | undefined {
    return this.#statement?.executionId;
  }

  /**
   * Stops observing the selection without clearing it.
   *
   * `presentationInterest` is the flag that says whether this reader is watching
   * what it holds. Ending interest is therefore not the same as clearing the
   * selection: there is no frame that states "no selection", and the execution
   * the reader was reading stays the connection's selection, qualified as not
   * observed. Sending nothing would leave the host addressing presentations to a
   * reader that stopped reading, which is the one thing the flag exists to
   * prevent.
   *
   * Returns no frame when the reader was not observing anything: there is no
   * interest to withdraw, and restating an execution it never claimed would be a
   * claim.
   */
  withdraw(): SelectionFrame[] {
    const statement = this.#statement;
    if (statement === undefined || !statement.observing) return [];
    const withdrawn: SelectionStatement = { executionId: statement.executionId, observing: false };
    const frames = selectionFrames(statement, withdrawn);
    this.#statement = withdrawn;
    return frames;
  }

  /**
   * Forgets the statement, as a replaced dataset requires.
   *
   * The selection was stated against a run that no longer exists, so nothing
   * about it applies — including a withdrawal. The next snapshot is a new claim.
   */
  forget(): void {
    this.#statement = undefined;
  }
}

/**
 * The frames a reader must send when its statement changes.
 *
 * `docs/run-observation-attachment.md`: a connection holds one selection and the
 * interest qualifies it, so naming a different execution is what ends interest
 * in the previous one. Naming the *old* execution with `false` to withdraw would
 * do the opposite — a `select` says what the reader is reading — so a move is
 * stated by naming where the reader went.
 *
 * A change of interest on the same execution is the other case, and that one is
 * stated by naming that execution again with the new value.
 */
export function selectionFrames(
  previous: SelectionStatement | undefined,
  next: SelectionStatement,
): SelectionFrame[] {
  if (previous !== undefined
    && previous.executionId === next.executionId
    && previous.observing === next.observing) {
    return [];
  }
  return [{ executionId: next.executionId, presentationInterest: next.observing }];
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
