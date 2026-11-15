/**
 * Submissions whose outcome the host has not yet reported.
 *
 * `docs/app-workspace.md` records the durable form as
 * `pendingRequestRefs: { hostId: string; requestId: string }[]` and requires the
 * lookup by that pair, because a request id is only meaningful against the host
 * it was submitted to: two enrolled hosts may hold the same one. Everything here
 * therefore takes the pair, and compares it field by field rather than joining
 * the halves into one string — `("a b", "c")` and `("a", "b c")` are different
 * submissions, and a joined key cannot tell them apart.
 *
 * An entry also holds the execution the submission was made against. The answer
 * names the request, not the execution, so the recorded one is the only true
 * account of what the action was against.
 */

export interface PendingRequest {
  /** The enrolled host that accepted the submission. */
  hostId: string;
  requestId: string;
  executionId: string;
  /**
   * The host's word for what became of the submission.
   *
   * Not typed as `ExecutionState`: this is the host's answer, and a client that
   * rejected a word it did not know would break against a host that grew one. The
   * status line shows the word the host used, so an unfamiliar answer still reads
   * as an answer rather than as a failed request.
   */
  answer: string;
}

/** Identifies one submission without reference to what it acts on. */
export interface PendingRequestKey {
  hostId: string;
  requestId: string;
}

/** Whether two references name the same submission. */
export function sameRequest(left: PendingRequestKey, right: PendingRequestKey): boolean {
  return left.hostId === right.hostId && left.requestId === right.requestId;
}

/** The pending submissions of one workspace, in the order they were recorded. */
export class PendingRequests {
  readonly #entries: PendingRequest[] = [];

  /** Records a submission the host accepted. */
  submit(entry: PendingRequest): void {
    this.#entries.push(entry);
  }

  /** The recorded submission for a pair, if the host has not settled it. */
  get(key: PendingRequestKey): PendingRequest | undefined {
    return this.#entries.find((entry) => sameRequest(entry, key));
  }

  /**
   * Records what the host answered when the reader asked again.
   *
   * This is a reconcile answer, not an acceptance: the submission was already
   * accepted when it was recorded. An answer about a submission this client no
   * longer holds changes nothing — a reload may have lost the record, and
   * resurrecting it would present a finished action as outstanding.
   */
  recordAnswer(key: PendingRequestKey, answer: string): void {
    const existing = this.get(key);
    if (existing === undefined) return;
    existing.answer = answer;
  }

  /**
   * Drops a submission the host reported finished.
   *
   * Dropping one this client does not hold is not an error: the record is a
   * session's memory of what it is waiting for, and that memory is lost on a
   * reload while the workspace journal keeps the reference. What the journal
   * needs is the answer, not this table's opinion of it, so the two are not
   * gated on each other.
   */
  settle(key: PendingRequestKey): void {
    const index = this.#entries.findIndex((entry) => sameRequest(entry, key));
    if (index < 0) return;
    this.#entries.splice(index, 1);
  }

  /** Every pending submission, in the order it was recorded. */
  entries(): PendingRequest[] {
    return [...this.#entries];
  }
}
