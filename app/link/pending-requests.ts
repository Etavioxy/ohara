/**
 * Submissions whose outcome the host has not yet reported.
 *
 * `docs/app-workspace.md` §State and meaningful operations: "Pending requests are
 * looked up by the `(hostId, requestId)` pair, because request identity is the
 * host's and two hosts may issue the same id." The pair is not a convenience: a
 * request id is chosen by the host, so a single key would let one host's answer
 * settle another host's submission.
 *
 * An entry holds the execution the submission was made against, because the
 * answer names the request rather than the execution; writing the request id into
 * that field would report a pending action against an execution that does not
 * exist.
 */

export interface PendingRequest {
  hostId: string;
  requestId: string;
  executionId: string;
  /** The state the host answered with when it accepted the submission. */
  acceptedState: string;
}

/** Identifies one submission without reference to what it acts on. */
export interface PendingRequestKey {
  hostId: string;
  requestId: string;
}

/** The pair as one comparable string, so a map key cannot be half a pair. */
export function pendingRequestKey(key: PendingRequestKey): string {
  return `${key.hostId}\u0000${key.requestId}`;
}

/** The pending submissions of one workspace, keyed by host and request. */
export class PendingRequests {
  readonly #entries = new Map<string, PendingRequest>();

  /** Records a submission the host accepted. */
  submit(entry: PendingRequest): void {
    this.#entries.set(pendingRequestKey(entry), entry);
  }

  /** The recorded submission for a pair, if the host has not settled it. */
  get(key: PendingRequestKey): PendingRequest | undefined {
    return this.#entries.get(pendingRequestKey(key));
  }

  /**
   * Records what the host answered about a submission.
   *
   * The execution is kept from submission: the answer names the request, not the
   * execution, so the recorded one is the only true account of what the action
   * was against.
   */
  accept(key: PendingRequestKey, acceptedState: string): void {
    const existing = this.get(key);
    if (existing === undefined) return;
    this.#entries.set(pendingRequestKey(key), { ...existing, acceptedState });
  }

  /** Drops a submission the host reported finished, returning whether it held one. */
  settle(key: PendingRequestKey): boolean {
    return this.#entries.delete(pendingRequestKey(key));
  }

  /** Every pending submission, in the order they were recorded. */
  entries(): PendingRequest[] {
    return [...this.#entries.values()];
  }

  /** The submissions one host has not settled, for a per-host view. */
  entriesForHost(hostId: string): PendingRequest[] {
    return this.entries().filter((entry) => entry.hostId === hostId);
  }
}
