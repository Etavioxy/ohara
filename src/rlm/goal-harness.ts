/**
 * Assesses goal fulfillment and continues through further rounds.
 *
 * `assess` stages the agent's judgment for settlement at the end of the turn.
 * `transition` records a task label and the explicit reason for a task change;
 * it does not expose checkpoint controls.
 *
 * A round is one continuation cycle, not a child call, tool call or provider
 * retry. The ceiling is configured separately from recursive limits. Missing or
 * malformed assessments do not imply fulfillment.
 */

export type GoalAssessment =
  | { outcome: "fulfilled"; supportingRefs: string[] }
  | { outcome: "unfulfilled"; unresolved: string[]; nextDirection: string };

export interface GoalTransition {
  label: string;
  reason: string;
}

export type GoalNext =
  | { kind: "continue"; round: number; nextDirection: string }
  | { kind: "fulfilled" }
  | { kind: "exhausted"; roundsConsumed: number; roundCeiling: number }
  | { kind: "waiting"; reason: "no_assessment" };

export class GoalHarness {
  readonly #roundCeiling: number;
  #roundsConsumed = 0;
  #staged: GoalAssessment | undefined;
  #pendingDirection: string | undefined;
  #fulfilled = false;

  constructor(options: { roundCeiling: number }) {
    this.#roundCeiling = options.roundCeiling;
  }

  get roundCeiling(): number {
    return this.#roundCeiling;
  }

  get roundsConsumed(): number {
    return this.#roundsConsumed;
  }

  /**
   * Carries spent rounds over from a persisted record.
   *
   * `docs/rlm-runtime.md` §Goal Harness: "automatic continuation consumes a
   * persisted goal round before delivering the next prompt." A restart that
   * began at zero would hand a goal that had spent its ceiling a fresh one.
   */
  restoreRounds(roundsConsumed: number): void {
    if (!Number.isSafeInteger(roundsConsumed) || roundsConsumed < 0) {
      throw new Error(`a restored round count must be a non-negative integer, not ${String(roundsConsumed)}`);
    }
    this.#roundsConsumed = roundsConsumed;
  }

  get fulfilled(): boolean {
    return this.#fulfilled;
  }

  stagedAssessment(): GoalAssessment | undefined {
    return this.#staged;
  }

  /** Stages an assessment; a malformed one is rejected rather than read as fulfilled. */
  assess(assessment: GoalAssessment): void {
    if (assessment.outcome === "fulfilled") {
      if (!Array.isArray(assessment.supportingRefs) || assessment.supportingRefs.length === 0) {
        throw new Error("a fulfilled assessment needs supporting result references");
      }
    } else if (assessment.outcome === "unfulfilled") {
      if (!Array.isArray(assessment.unresolved) || typeof assessment.nextDirection !== "string") {
        throw new Error("an unfulfilled assessment needs unresolved work and a proposed next direction");
      }
    } else {
      throw new Error(`unknown goal assessment outcome: ${String((assessment as { outcome?: string }).outcome)}`);
    }
    this.#staged = assessment;
  }

  /** Records a task transition; the host uses it as the Checkpoint Hook signal. */
  transition(transition: GoalTransition): GoalTransition {
    return { label: transition.label, reason: transition.reason };
  }

  /**
   * Settles the staged assessment at the end of the turn.
   *
   * Settlement decides what the agent claimed; it does not decide whether
   * another round follows. A round is consumed by the continuation that
   * delivers it, in `next`, because a settled unfulfilled turn at the ceiling
   * produces no continuation and must not have spent budget for one.
   */
  settleTurn(): void {
    const staged = this.#staged;
    this.#staged = undefined;
    if (staged === undefined) {
      // A turn that staged nothing is not a request for another round, so the
      // direction from an earlier turn is not handed out as if the agent had
      // just proposed it.
      this.#pendingDirection = undefined;
      return;
    }
    if (staged.outcome === "fulfilled") {
      this.#fulfilled = true;
      this.#pendingDirection = undefined;
      return;
    }
    this.#pendingDirection = staged.nextDirection;
  }

  /**
   * Reports what the host should do next.
   *
   * A settled unfulfilled assessment is what asks for another round, so the
   * direction it proposed is carried into the continuation. The direction is
   * consumed here: handing the same one out twice would deliver a direction the
   * agent already followed as if it were a fresh decision.
   * */
  next(): GoalNext {
    if (this.#fulfilled) return { kind: "fulfilled" };
    const direction = this.#pendingDirection;
    if (direction === undefined) return { kind: "waiting", reason: "no_assessment" };
    // The ceiling bounds how many continuations are delivered, so it is checked
    // before one is counted. Counting first made a ceiling of N deliver N-1.
    if (this.#roundsConsumed >= this.#roundCeiling) {
      return { kind: "exhausted", roundsConsumed: this.#roundsConsumed, roundCeiling: this.#roundCeiling };
    }
    this.#pendingDirection = undefined;
    this.#roundsConsumed += 1;
    return { kind: "continue", round: this.#roundsConsumed, nextDirection: direction };
  }
}
