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
   * An unfulfilled goal consumes one persisted round; a fulfilled one does not.
   */
  settleTurn(): void {
    const staged = this.#staged;
    this.#staged = undefined;
    if (staged === undefined) return;
    if (staged.outcome === "fulfilled") {
      this.#fulfilled = true;
      this.#pendingDirection = undefined;
      return;
    }
    this.#roundsConsumed += 1;
    this.#pendingDirection = staged.nextDirection;
  }

  /**
   * Reports what the host should do next.
   *
   * A settled unfulfilled assessment is what asks for another round, so the
   * direction it proposed is carried into the continuation.
   * */
  next(): GoalNext {
    if (this.#fulfilled) return { kind: "fulfilled" };
    if (this.#roundsConsumed >= this.#roundCeiling) {
      return { kind: "exhausted", roundsConsumed: this.#roundsConsumed, roundCeiling: this.#roundCeiling };
    }
    if (this.#pendingDirection !== undefined) {
      return { kind: "continue", round: this.#roundsConsumed + 1, nextDirection: this.#pendingDirection };
    }
    return { kind: "waiting", reason: "no_assessment" };
  }
}
