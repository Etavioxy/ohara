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
