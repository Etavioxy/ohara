/**
 * Holds one Goal Harness per execution.
 *
 * The harness is per session, not per host: one session's assessment is not
 * another's, and a shared harness would let two executions consume each other's
 * rounds. The ceiling comes from the deployment configuration, so the number the
 * user's file prints is the number the host honours.
 */

import { GoalHarness } from "../rlm/goal-harness.js";

export interface GoalHarnessesOptions {
  /** The continuation ceiling for a new harness. */
  roundCeiling: number;
}

export class GoalHarnesses {
  readonly #options: GoalHarnessesOptions;
  readonly #harnesses = new Map<string, GoalHarness>();

  constructor(options: GoalHarnessesOptions) {
    this.#options = options;
  }

  /** The harness for one execution, created on first use. */
  for(executionId: string): GoalHarness {
    const existing = this.#harnesses.get(executionId);
    if (existing !== undefined) return existing;
    const created = new GoalHarness({ roundCeiling: this.#options.roundCeiling });
    this.#harnesses.set(executionId, created);
    return created;
  }

  /**
   * The harness for an execution, without creating one.
   *
   * A tool call from an execution the host never launched is refused rather than
   * given a fresh harness: a new harness has consumed no rounds, so it would
   * reset a ceiling by being asked for the wrong execution.
   */
  find(executionId: string): GoalHarness | undefined {
    return this.#harnesses.get(executionId);
  }

  /** Drops an execution's harness when its generation is replaced. */
  forget(executionId: string): void {
    this.#harnesses.delete(executionId);
  }
}
