/**
 * Submissions whose outcome the host has not yet reported.
 *
 * `docs/app-workspace.md` records the durable form as
 * `pendingRequestRefs: { hostId: string; requestId: string }[]` and requires the
 * lookup by that pair, because a request id is only meaningful against the host
 * it was submitted to: two hosts may hold the same one. Everything here
 * therefore takes the pair, and compares it field by field rather than joining
 * the halves into one string — `("a b", "c")` and `("a", "b c")` are different
 * submissions, and a joined key cannot tell them apart.
 *
 * An entry also holds the execution the submission was made against. The answer
 * names the request, not the execution, so the recorded one is the only true
 * account of what the action was against.
 */

export interface PendingRequestKey {
  /**
   * The host the submission was addressed to.
   *
   * `docs/app-workspace.md`: the identity is an enrolled host where one exists,
   * and the serving origin until it does. This module only needs it to be stable
   * across a request's life, which both are.
   */
  hostId: string;
  requestId: string;
}

export interface PendingRequest extends PendingRequestKey {
  executionId: string;
  /**
   * What is known about the submission: the host's word once it has one.
   *
   * Before the host answers, the row reads `submitted` — a word this client wrote,
   * and the reason the field is not typed as an execution state: the host may
   * report a word no state machine here knows, and a client that rejected it would
   * break against a host that grew one. `answered` says which of the two the row
   * holds, so the status line never presents the client's own word as the host's.
   */
  answer: string;
  /** Whether `answer` came from the host or is this client's record of sending. */
  answered: boolean;
}

/**
 * Whether two references name the same submission.
 *
 * Exported because the workspace journal keeps its own list of outstanding
 * references and has to answer the same question. Two copies of "a submission is
 * this pair" is how the journal and the live store come to disagree about which
 * submission a settlement names.
 */
export function sameRequest(left: PendingRequestKey, right: PendingRequestKey): boolean {
  return left.hostId === right.hostId && left.requestId === right.requestId;
}

/** The pending submissions of one workspace, in the order they were recorded. */
export class PendingRequests {
  readonly #entries: PendingRequest[] = [];

  /** Records a submission this client is sending, before the host answers. */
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
    existing.answered = true;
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
