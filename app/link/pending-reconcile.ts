/**
 * Reading again what the host has not answered yet.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "A control is visibly
 * pending until durable acceptance; after network loss it reconciles by the
 * `(hostId, requestId)` pair." The loss is what makes this a sweep rather than a
 * follow-up: the answer that was lost is exactly the one no local callback will
 * ever see.
 *
 * Only a host/request pair is needed for a lookup, including after a reload.
 */

import { ControlRefusal } from "./control.js";
import type { PendingRequestKey } from "./pending-requests.js";
import { TERMINAL_EXECUTION_STATES, type ExecutionState } from "./projection-store.js";

/** What the host answered about one request. */
export interface ReconciledOutcome {
  requestId: string;
  state: string;
  /** The host's own account of a refusal, when it recorded one. */
  detail?: string;
}

/** One submission whose answer arrived, and what the answer was. */
export interface SettledSubmission {
  key: PendingRequestKey;
  outcome: ReconciledOutcome;
}

/**
 * The reason a settled refusal has to show, or `undefined` when nothing was refused.
 *
 * `docs/presentation-harness.md` §Controls: "A refusal ends pending and displays the reason."
 * The reason has to survive the sweep: a reconciled refusal whose text is dropped settles the
 * row and tells the reader nothing, which is worse than the pending state it replaced — that
 * at least said something was still in flight.
 *
 * Named here rather than read inline by the caller because this is the rule, and a rule the
 * caller applies by hand is one the next caller can omit.
 */
export function refusalReasonOf(
  settled: readonly SettledSubmission[],
): { requestId: string; message: string } | undefined {
  for (const entry of settled) {
    if (entry.outcome.state !== "failed") continue;
    if (entry.outcome.detail === undefined || entry.outcome.detail.length === 0) continue;
    // The request identity travels with the reason: an alert that says only what went wrong
    // leaves the reader unable to tell which action it was about, and the refusal banner the
    // direct-submit path already uses names both.
    return { requestId: entry.outcome.requestId, message: entry.outcome.detail };
  }
  return undefined;
}

/**
 * Whether an answer ends the action it reports on.
 *
 * The host's word is compared against the same terminal set the run uses, so an
 * `interrupted` execution settles its request the way a `stopped` one does. A
 * second set here would be a second answer to "is this finished?", and the two
 * would drift a state apart without anything reporting it.
 */
export function isSettled(state: string): boolean {
  return TERMINAL_EXECUTION_STATES.has(state as ExecutionState);
}

/**
 * What a lookup failure means for the submission that asked.
 *
 * `docs/host-connection-protocol.md` §Request lookup answers a repeated request with
 * "pending, completed or failed outcome, with safe error". A refusal is an *answer* — the
 * host read the request and declined it — so the submission is settled and the reason is
 * kept. A transport failure is not: the host may have recorded the request and acted, so the
 * reference stays outstanding and the next sweep asks again.
 *
 * Telling the two apart here is what keeps a refused submission from staying pending
 * forever. The distinction cannot be made at the `ask` boundary, because that is where the
 * two arrive looking alike.
 */

/**
 * Asks one host about the submissions addressed to it, returning what it answered.
 *
 * The host is a parameter rather than context around the sweep because the
 * transport is addressed to one host: asking it about another host's request
 * would read this host's answer as that one's. Entries addressed elsewhere are
 * left alone, and the caller asks that host when it has one: this sweep is one
 * host's question, not the only question, so skipping an entry is leaving it for
 * the client that can read it rather than abandoning it.
 *
 * One failure does not stop the rest: a request whose read failed stays pending,
 * and the other answers are still worth having. The caller applies the results,
 * so this function neither touches the store nor the workspace journal — the two
 * things it would have to keep in step are the caller's to keep.
 */
export async function reconcileOutstanding(
  pending: { entries(): Iterable<PendingRequestKey> },
  hostId: string,
  ask: (requestId: string) => Promise<ReconciledOutcome>,
): Promise<SettledSubmission[]> {
  const settled: SettledSubmission[] = [];
  for (const entry of pending.entries()) {
    if (entry.hostId !== hostId) continue;
    let outcome: ReconciledOutcome;
    try {
      outcome = await ask(entry.requestId);
    } catch (error) {
      // A refusal is an answer and settles the submission; anything else is a read that
      // failed and leaves it outstanding. Reporting both as "still pending" was the defect
      // this branch exists to end: a refused submission could never settle.
      if (!(error instanceof ControlRefusal)) continue;
      settled.push({
        key: entry,
        outcome: { requestId: entry.requestId, state: "failed", detail: error.detail ?? error.message },
      });
      continue;
    }
    if (!isSettled(outcome.state)) continue;
    // The entry already carries the pair, so it is its own key: `PendingRequest`
    // extends `PendingRequestKey` rather than repeating the two fields.
    settled.push({ key: entry, outcome });
  }
  return settled;
}
