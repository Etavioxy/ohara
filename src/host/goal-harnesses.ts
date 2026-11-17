/**
 * Holds one Goal Harness per execution.
 *
 * The harness is per session, not per host: one session's assessment is not
 * another's, and a shared harness would let two executions consume each other's
 * rounds. The ceiling comes from the deployment configuration, so the number the
 * user's file prints is the number the host honours.
 *
 * Rounds are persisted, not counted in memory. `docs/rlm-runtime.md` §Goal
 * Harness: "automatic continuation consumes a persisted goal round before
 * delivering the next prompt." A count that lived only in this process would
 * reset on restart, so a goal that had spent its ceiling would silently get a
 * fresh one.
 */

import { GoalHarness } from "../rlm/goal-harness.js";

/** The durable record of one execution's goal rounds. */
export interface GoalRoundRecord {
  executionId: string;
  roundsConsumed: number;
  roundCeiling: number;
  assessmentRef?: string;
}

export interface GoalRoundStore {
  readGoal(executionId: string): GoalRoundRecord | undefined;
  recordGoal(row: GoalRoundRecord): void;
}

export interface GoalHarnessesOptions {
  /** The continuation ceiling for a new harness. */
  roundCeiling: number;
  /** Where spent rounds are kept; omitted only where nothing survives the process. */
  store?: GoalRoundStore;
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
    const created = this.#restore(executionId);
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

  /**
   * Writes the rounds an execution has spent.
   *
   * Called after a round is consumed, so the count a restart reads is the count
   * the host had reached rather than the count it started with.
   */
  persist(executionId: string): void {
    const harness = this.#harnesses.get(executionId);
    if (harness === undefined || this.#options.store === undefined) return;
    this.#options.store.recordGoal({
      executionId,
      roundsConsumed: harness.roundsConsumed,
      roundCeiling: harness.roundCeiling,
    });
  }

  /**
   * Rebuilds a harness from its persisted rounds.
   *
   * A record whose ceiling differs from the configured one keeps the configured
   * ceiling: the deployment's current setting is the authority, and a stored
   * number would let an old file outlive an edit to it. The spent count is
   * carried over, because that is the budget already used.
   */
  #restore(executionId: string): GoalHarness {
    const stored = this.#options.store?.readGoal(executionId);
    const harness = new GoalHarness({ roundCeiling: this.#options.roundCeiling });
    if (stored === undefined) return harness;
    harness.restoreRounds(stored.roundsConsumed);
    return harness;
  }
}
