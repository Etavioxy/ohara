/**
 * Tracks which workspace views read each run.
 *
 * The workspace owns view lifetimes; this module turns changes to those
 * lifetimes into attachment effects. A run has one attachment while at least
 * one view reads it, and closing a duplicate never detaches its siblings.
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
   * landing is not a reason to move the reader off the execution it chose.
   */
  observeDefault(executionId: string): SelectionFrame[] {
    if (this.#selectedExecutionId !== undefined) return [];
    return this.observe(executionId);
  }

  /** The execution this reader is reading, if it has said. */
  selected(): string | undefined {
    return this.#selectedExecutionId;
  }

  /** Forgets the selection, so a later claim does not withdraw an interest it does not hold. */
  forget(): void {
    this.#selectedExecutionId = undefined;
  }
}

/**
 * The frames a reader must send when it starts reading another execution.
 *
 * Selection is what the reader reads; presentation interest is whether it may
 * be targeted there. Moving the selection therefore withdraws interest from the
 * execution being left and claims it on the one being read. Sending only the
 * claim would leave the old execution looking observed by a reader that has
 * moved on, and a presentation generated for it would target nobody.
 */
export function selectionFrames(
  previouslySelected: string | undefined,
  selected: string,
): SelectionFrame[] {
  if (previouslySelected === selected) return [];
  return [
    ...(previouslySelected === undefined
      ? []
      : [{ executionId: previouslySelected, presentationInterest: false }]),
    { executionId: selected, presentationInterest: true },
  ];
}

export class RunObservationInterestTracker {
  readonly #runByView = new Map<string, string>();
  readonly #viewsByRun = new Map<string, Set<string>>();

  /** Retains a view's interest, returning only transitions the transport must apply. */
  retain(viewId: string, runId: string): RunObservationAttachmentEffect[] {
    if (this.#runByView.get(viewId) === runId) return [];

    const effects = this.release(viewId);
    let views = this.#viewsByRun.get(runId);
    if (views === undefined) {
      views = new Set();
      this.#viewsByRun.set(runId, views);
      effects.push({ kind: "attach", runId });
    }
    views.add(viewId);
    this.#runByView.set(viewId, runId);
    return effects;
  }

  /** Releases one view and detaches only when no sibling still reads the run. */
  release(viewId: string): RunObservationAttachmentEffect[] {
    const runId = this.#runByView.get(viewId);
    if (runId === undefined) return [];

    this.#runByView.delete(viewId);
    const views = this.#viewsByRun.get(runId)!;
    views.delete(viewId);
    if (views.size === 0) {
      this.#viewsByRun.delete(runId);
      return [{ kind: "detach", runId }];
    }
    return [];
  }
}
