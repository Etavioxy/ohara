/**
 * Reading again what the host has not answered yet.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "A control is visibly
 * pending until durable acceptance; after network loss it reconciles by request
 * ID." The loss is what makes this a sweep rather than a follow-up: the answer
 * that was lost is exactly the one no local callback will ever see.
 *
 * The client only asks about submissions it recorded. A reference the workspace
 * journal kept but this session never saw — a reload — has no execution to
 * report against, so it stays outstanding in the journal, which is what makes it
 * durable rather than remembered.
 */

import type { PendingRequest, PendingRequestKey, PendingRequests } from "./pending-requests.js";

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
 * Which of the host's states end a submission rather than extending it.
 *
 * The same set the run itself calls terminal, `interrupted` included: a host that
 * reports an interrupted execution has no further work to answer about, so
 * treating that word as progress would leave the row pending forever.
 */
const TERMINAL_STATES: ReadonlySet<string> = new Set(["stopped", "completed", "failed", "interrupted"]);

/** Whether an answer ends the action it reports on. */
export function isSettled(state: string): boolean {
  return TERMINAL_STATES.has(state);
}

/**
 * Asks the host about every submission still pending, returning what it answered.
 *
 * One failure does not stop the rest: a request whose read failed stays pending,
 * and the other answers are still worth having. The caller applies the results,
 * so this function neither touches the store nor the workspace journal — the two
 * things it would have to keep in step are the caller's to keep.
 */
export async function reconcileOutstanding(
  pending: PendingRequests,
  ask: (requestId: string) => Promise<ReconciledOutcome>,
): Promise<SettledSubmission[]> {
  const settled: SettledSubmission[] = [];
  for (const entry of pending.entries()) {
    let outcome: ReconciledOutcome;
    try {
      outcome = await ask(entry.requestId);
    } catch {
      continue;
    }
    if (!isSettled(outcome.state)) continue;
    settled.push({ key: keyOf(entry), outcome });
  }
  return settled;
}

function keyOf(entry: PendingRequest): PendingRequestKey {
  return { hostId: entry.hostId, requestId: entry.requestId };
}
