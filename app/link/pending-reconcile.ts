/**
 * Reading again what the host has not answered yet.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "A control is visibly
 * pending until durable acceptance; after network loss it reconciles by the
 * `(hostId, requestId)` pair." The loss is what makes this a sweep rather than a
 * follow-up: the answer that was lost is exactly the one no local callback will
 * ever see.
 *
 * The client only asks about submissions it recorded. A reference the workspace
 * journal kept but this session never saw — a reload — has no execution to
 * report against, so it stays outstanding in the journal, which is what makes it
 * durable rather than remembered.
 */

import type { PendingRequestKey, PendingRequests } from "./pending-requests.js";
import { TERMINAL_EXECUTION_STATES, type ExecutionState } from "./projection-store.js";

/** What the host answered about one request. */
export interface ReconciledOutcome {
  requestId: string;
  state: string;
}

/** One submission whose answer arrived, and what the answer was. */
export interface SettledSubmission {
  key: PendingRequestKey;
  outcome: ReconciledOutcome;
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
  pending: PendingRequests,
  hostId: string,
  ask: (requestId: string) => Promise<ReconciledOutcome>,
): Promise<SettledSubmission[]> {
  const settled: SettledSubmission[] = [];
  for (const entry of pending.entries()) {
    if (entry.hostId !== hostId) continue;
    let outcome: ReconciledOutcome;
    try {
      outcome = await ask(entry.requestId);
    } catch {
      continue;
    }
    if (!isSettled(outcome.state)) continue;
    // The entry already carries the pair, so it is its own key: `PendingRequest`
    // extends `PendingRequestKey` rather than repeating the two fields.
    settled.push({ key: entry, outcome });
  }
  return settled;
}
