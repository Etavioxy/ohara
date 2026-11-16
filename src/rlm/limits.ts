/**
 * Applies recursive limits.
 *
 * Limits cover nesting depth, cumulative launched children and simultaneously
 * runnable children. Cumulative launched count never decreases when a child
 * finishes; only a reservation cancelled before launch is refunded. Depth is
 * computed from the persisted parent chain, not accepted from the model.
 *
 * A reservation is a token: refunding it twice, or refunding one that already
 * launched, is an error rather than a silent no-op, because a drifted counter
 * would quietly change how much budget the tree has left.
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

export interface QueuedWork {
  id: number;
  depth: number;
  state: "queued" | "started" | "cancelled";
}

export class RecursionLimits {
  #config: RecursionLimitConfig;
  #launchedCount = 0;
  #reservedCount = 0;
  #runnableCount = 0;
  #suspendedCount = 0;
  #nextReservationId = 1;
  #nextQueuedId = 1;
  readonly #openReservations = new Set<number>();
  readonly #queue: QueuedWork[] = [];

  constructor(config: RecursionLimitConfig) {
    this.#config = { ...config };
  }

  get launched(): number {
    return this.#launchedCount;
  }

  get reserved(): number {
    return this.#reservedCount;
  }

  get runnable(): number {
    return this.#runnableCount;
  }

  get queued(): QueuedWork[] {
    return this.#queue.filter((work) => work.state === "queued");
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
    if (this.#launchedCount + this.#reservedCount >= this.#config.maxInvocations) {
      throw new LimitError("cumulative", [
        `cumulative launches ${this.#launchedCount + this.#reservedCount} reached the ceiling ${this.#config.maxInvocations}`,
      ]);
    }
    this.#reservedCount += 1;
    const reservation: Reservation = { id: this.#nextReservationId++, depth: input.depth };
    this.#openReservations.add(reservation.id);
    return reservation;
  }

  /**
   * Converts a reservation into a launch and takes a runnable permit.
   *
   * The concurrency ceiling is enforced here: a launch beyond it is refused
   * rather than silently exceeding the configured capacity.
   */
  launch(reservation: Reservation): void {
    if (!this.#openReservations.has(reservation.id)) {
      throw new Error(`reservation ${reservation.id} is not open`);
    }
    if (this.#runnableCount >= this.#config.maxRunnableChildren) {
      throw new LimitError("concurrency", [
        `runnable children ${this.#runnableCount} reached the ceiling ${this.#config.maxRunnableChildren}`,
      ]);
    }
    this.#openReservations.delete(reservation.id);
    this.#reservedCount -= 1;
    this.#launchedCount += 1;
    this.#runnableCount += 1;
  }

  /** Refunds a reservation cancelled before launch. */
  cancelReservation(reservation: Reservation): void {
    if (!this.#openReservations.has(reservation.id)) {
      throw new Error(`reservation ${reservation.id} is not open and cannot be refunded`);
    }
    this.#openReservations.delete(reservation.id);
    this.#reservedCount -= 1;
  }

  /**
   * A finished child releases its runnable permit; the cumulative count stays.
   *
   * The released permit is what a queued invocation has been waiting for, so the
   * release reports whether one became admissible.
   */
  complete(): number | undefined {
    if (this.#runnableCount > 0) this.#runnableCount -= 1;
    const next = this.#queue.find((candidate) => candidate.state === "queued");
    if (next === undefined) return undefined;
    return this.#admit(next) ? next.id : undefined;
  }

  /**
   * Queues work that cannot start at the current concurrency.
   *
   * The entry is cancellable and is rechecked against the limits before it
   * starts.
   */
  enqueue(input: { depth: number }): QueuedWork {
    if (input.depth > this.#config.maxDepth) {
      throw new LimitError("depth", [`depth ${input.depth} exceeds the ceiling ${this.#config.maxDepth}`]);
    }
    const work: QueuedWork = { id: this.#nextQueuedId++, depth: input.depth, state: "queued" };
    this.#queue.push(work);
    return work;
  }

  /** Starts the oldest queued entry that the current limits admit. */
  dequeue(): QueuedWork | undefined {
    const work = this.#queue.find((candidate) => candidate.state === "queued");
    if (work === undefined) return undefined;
    return this.#admit(work) ? work : undefined;
  }

  /**
   * Starts one named queued entry if the limits admit it.
   *
   * Admission is per entry rather than by queue position: a waiter that has been
   * woken addresses its own work, and promoting whichever entry happens to be
   * first would start a different invocation than the one that was woken.
   */
  dequeueSpecific(workId: number): QueuedWork | undefined {
    const work = this.#queue.find((candidate) => candidate.id === workId);
    if (work === undefined || work.state !== "queued") return undefined;
    return this.#admit(work) ? work : undefined;
  }

  /** Rechecks the limits and starts `work` when they admit it. */
  #admit(work: QueuedWork): boolean {
    if (this.#runnableCount >= this.#config.maxRunnableChildren) return false;
    if (this.#launchedCount + this.#reservedCount >= this.#config.maxInvocations) return false;
    work.state = "started";
    this.#launchedCount += 1;
    this.#runnableCount += 1;
    return true;
  }

  /** Cancels a queued entry before it starts. */
  cancelQueued(workId: number): QueuedWork {
    const work = this.#queue.find((candidate) => candidate.id === workId);
    if (work === undefined) {
      throw new Error(`unknown queued work: ${workId}`);
    }
    if (work.state === "queued") work.state = "cancelled";
    return work;
  }

  /** A child waiting for its own descendants releases its runnable permit. */
  suspendForDescendants(): void {
    if (this.#runnableCount > 0) {
      this.#runnableCount -= 1;
      this.#suspendedCount += 1;
    }
  }

  /** It reacquires a permit before requesting another model turn. */
  resumeAfterDescendants(): void {
    if (this.#suspendedCount > 0) {
      this.#suspendedCount -= 1;
      this.#runnableCount += 1;
    }
  }

  /**
   * A lowered limit prevents additional launches that exceed it.
   *
   * A patch value that is not a number is rejected rather than written through:
   * `exactOptionalPropertyTypes` is off, so `lower({ maxDepth: undefined })`
   * compiles, and writing it would make every depth comparison false and turn the
   * ceiling off without saying so.
   */
  lower(patch: Partial<RecursionLimitConfig>): void {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`lowering ${key} needs a finite number, not ${String(value)}`);
      }
      if (value > this.#config[key as keyof RecursionLimitConfig]) {
        throw new Error(
          `lowering ${key} cannot raise it from ${this.#config[key as keyof RecursionLimitConfig]} to ${value}`,
        );
      }
    }
    this.#config = { ...this.#config, ...patch };
  }
}
