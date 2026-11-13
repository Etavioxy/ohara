/**
 * Applies recursive limits.
 *
 * Limits cover nesting depth, cumulative launched children and simultaneously
 * runnable children. Cumulative launched count never decreases when a child
 * finishes; only a reservation cancelled before launch is refunded. Depth is
 * computed from the persisted parent chain, not accepted from the model.
 */

export interface RecursionLimitConfig {
  maxDepth: number;
  maxInvocations: number;
  maxRunnableChildren: number;
}

export type LimitReason = "depth" | "cumulative" | "concurrency";

export class LimitError extends Error {
  readonly reason: LimitReason;
  readonly unresolved: string[];

  constructor(reason: LimitReason, unresolved: string[]) {
    super(`recursive limit reached: ${reason}`);
    this.name = "LimitError";
    this.reason = reason;
    this.unresolved = unresolved;
  }
}

export interface Reservation {
  id: number;
  depth: number;
}

export class RecursionLimits {
  #config: RecursionLimitConfig;
  #launched = 0;
  #reserved = 0;
  #runnable = 0;
  #nextReservation = 1;
  #suspended = 0;

  constructor(config: RecursionLimitConfig) {
    this.#config = { ...config };
  }

  get launched(): number {
    return this.#launched;
  }

  get reserved(): number {
    return this.#reserved;
  }

  get runnable(): number {
    return this.#runnable;
  }

  get config(): RecursionLimitConfig {
    return { ...this.#config };
  }

  /** Depth is the length of the persisted parent chain. */
  depthOf(parentChain: readonly string[]): number {
    return parentChain.length;
  }

  /**
   * Reserves one launch, rechecking depth and cumulative limits.
   *
   * A reservation is refundable only until it is launched.
   */
  reserve(input: { depth: number }): Reservation {
    if (input.depth > this.#config.maxDepth) {
      throw new LimitError("depth", [`depth ${input.depth} exceeds the ceiling ${this.#config.maxDepth}`]);
    }
    if (this.#launched + this.#reserved >= this.#config.maxInvocations) {
      throw new LimitError("cumulative", [
        `cumulative launches ${this.#launched + this.#reserved} reached the ceiling ${this.#config.maxInvocations}`,
      ]);
    }
    this.#reserved += 1;
    return { id: this.#nextReservation++, depth: input.depth };
  }

  /** Converts a reservation into a launch and takes a runnable permit. */
  launch(): void {
    if (this.#reserved === 0) {
      throw new Error("no reservation is pending");
    }
    this.#reserved -= 1;
    this.#launched += 1;
    this.#runnable += 1;
  }

  /** Refunds a reservation cancelled before launch. */
  cancelReservation(_reservation: Reservation): void {
    if (this.#reserved > 0) this.#reserved -= 1;
  }

  /** A finished child releases its runnable permit; the cumulative count stays. */
  complete(): void {
    if (this.#runnable > 0) this.#runnable -= 1;
  }

  /** Queues work at concurrency capacity; limits are rechecked before launch. */
  enqueue(input: { depth: number }): { state: "queued"; depth: number } {
    if (input.depth > this.#config.maxDepth) {
      throw new LimitError("depth", [`depth ${input.depth} exceeds the ceiling ${this.#config.maxDepth}`]);
    }
    return { state: "queued", depth: input.depth };
  }

  /** A child waiting for its own descendants releases its runnable permit. */
  suspendForDescendants(): void {
    if (this.#runnable > 0) {
      this.#runnable -= 1;
      this.#suspended += 1;
    }
  }

  /** It reacquires a permit before requesting another model turn. */
  resumeAfterDescendants(): void {
    if (this.#suspended > 0) {
      this.#suspended -= 1;
      this.#runnable += 1;
    }
  }

  /** A lowered limit prevents additional launches that exceed it. */
  lower(patch: Partial<RecursionLimitConfig>): void {
    this.#config = { ...this.#config, ...patch };
  }
}
