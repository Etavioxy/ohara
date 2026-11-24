/**
 * Submitting one **New Run**.
 *
 * `docs/app-experience.md` §New Run: "**Start Run** journals the request before sending and prevents
 * duplicate submission while unsettled. A confirmed start in the originating dialog opens the exact Run
 * returned by the host in a new tab. Refusal preserves the prompt. If the reply is lost, show an unknown
 * outcome and look up the original request on the original host, regardless of later preference
 * changes. Recovery that happens after leaving the dialog offers the confirmed Run as a link instead of
 * moving focus."
 *
 * Five rules, and each is a separate failure if the shell does it by hand:
 *
 * - The reference is written **before** the request leaves, so a crash between the two leaves a
 *   submission this client knows to look up rather than one it cannot name.
 * - A second press while the first is unsettled sends nothing. The host would dedupe it by request
 *   identity, but only for the identity it was given; a client that minted a second one has started two
 *   Runs.
 * - A refusal is an answer: it settles the journal's reference and keeps the prompt, which is the work
 *   the reader already typed.
 * - A lost reply is not a refusal and not a success. It keeps the reference and asks the **original**
 *   host, because a later preference change is a different host that never saw the request.
 * - The confirmed identity is the host's. A client that predicted one would open a tab for a Run that
 *   may not exist.
 *
 * The module takes the journal, the transport and the identity as arguments: nothing here reads a
 * clock, a host or a store, so the rules can be checked without one.
 */

import type { NewRunReadiness } from "./new-run.js";

/** What a start has become, as the dialog has to show it. */
export type NewRunSubmission =
  /** Nothing has been submitted from this dialog. */
  | { kind: "idle" }
  /**
   * The reference is written and the request is in flight.
   *
   * The host recorded at this moment is the one a lost reply is looked up against, so it travels with
   * the state rather than being read again later.
   */
  | { kind: "sending"; requestId: string; hostId: string }
  /** The host accepted it and named the Run, which is what the originating dialog opens. */
  | { kind: "started"; requestId: string; hostId: string; executionId: string }
  /** The host answered no. The prompt is the reader's and is still theirs to resend. */
  | { kind: "refused"; requestId: string; hostId: string; reason: string }
  /**
   * The reply was lost and the lookup did not settle it.
   *
   * `undefined` for `executionId` means the original host still has not answered; a Run here is the
   * lookup's own answer, offered as a link rather than opened under the reader.
   */
  | { kind: "unknown"; requestId: string; hostId: string; executionId?: string };

/** The durable half: the journal that outlives this dialog. */
export interface NewRunJournal {
  /** Writes the reference; `false` means it could not be saved, so nothing may be sent. */
  record(key: { requestId: string; hostId: string }): Promise<boolean>;
  /** Drops the reference, because an answer has settled the submission. */
  settle(key: { requestId: string; hostId: string }): Promise<void>;
}

export interface NewRunTransport {
  /** Submits the start to one host. */
  start(
    hostId: string,
    input: {
      requestId: string;
      action: { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string };
    },
  ): Promise<{ status: number; body: unknown }>;
  /** Asks one host what became of a request identity it was given. */
  lookup(hostId: string, requestId: string): Promise<{ status: number; body: unknown }>;
}

export interface NewRunSubmissionInput {
  /** The state the dialog is in; a submission only proceeds from a settled one. */
  state: NewRunSubmission;
  /** What the dialog would start. A refusal to start is already the dialog's to show. */
  readiness: NewRunReadiness;
  /** The identity to submit under, minted by the caller so it exists before the request does. */
  requestId: string;
  /** The host the dialog is addressed to, read once and kept for a lost reply. */
  hostId: string;
  /** The opening prompt, when the reader typed one. */
  prompt?: string;
  journal: NewRunJournal;
  transport: NewRunTransport;
}

/**
 * Whether the dialog may submit now.
 *
 * Exported because the disabled state of **Start Run** and the guard inside `submitNewRun` have to
 * agree; a button that offered a press the submission would drop is a button that does nothing.
 */
export function canSubmit(state: NewRunSubmission, readiness: NewRunReadiness): boolean {
  if (isUnsettled(state)) return false;
  return readiness.kind === "ready";
}

/**
 * Whether a submission has been made and not yet answered.
 *
 * `docs/app-experience.md` §New Run: "**Start Run** journals the request before sending and prevents
 * duplicate submission while unsettled." Unsettled is a property of a submission, not of a dialog:
 * three of these states have no answer yet, and a refusal is an answer.
 *
 * Exported beside `canSubmit` because the button needs both and they answer different questions —
 * whether a press would submit, and what the button says. A dialog that cannot start a run is not
 * unsettled; reading the two as one shows "Starting…" over work nobody started.
 */
export function isUnsettled(state: NewRunSubmission): boolean {
  return state.kind === "sending" || state.kind === "started" || state.kind === "unknown";
}

/**
 * Submits one start, returning the state it reached.
 *
 * A state that cannot submit is returned unchanged rather than rejected: the guard is what the button's
 * disabled attribute mirrors, and a throw here would be an error the reader cannot act on.
 */
export async function submitNewRun(input: NewRunSubmissionInput): Promise<NewRunSubmission> {
  if (!canSubmit(input.state, input.readiness)) return input.state;
  const { readiness, requestId, hostId, journal, transport } = input;
  // Narrowed by `canSubmit`; restated so the references below are the ready ones rather than a cast.
  if (readiness.kind !== "ready") return input.state;

  const key = { requestId, hostId };
  if (!await journal.record(key)) {
    // The reference never reached the device, so the request does not leave: a submission this client
    // cannot name after a restart is one it could neither settle nor look up.
    return { kind: "refused", requestId, hostId, reason: "The request was not sent because it could not be saved on this device." };
  }

  const sending: NewRunSubmission = { kind: "sending", requestId, hostId };
  let response: { status: number; body: unknown };
  try {
    response = await transport.start(hostId, {
      requestId,
      action: {
        kind: "start",
        aboutMeRef: readiness.aboutMe,
        whitherRef: readiness.whither,
        // The prompt is the dialog's own text, not part of the readiness: what can be started and what
        // the reader typed are different facts, and a blank one is not sent at all.
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      },
    });
  } catch {
    // The reply is lost: the host may have started the Run. The reference stays, and the lookup names
    // the host this request was addressed to — never whichever host is preferred now.
    return await lookUp({ requestId, hostId, journal, transport });
  }

  const executionId = executionIdOf(response.body);
  if (response.status === 202 || response.status === 200) {
    if (executionId === undefined) {
      // Accepted, and the answer does not name the Run: the same unknown outcome as a lost reply, and
      // the same lookup, because the accepted request does exist on this host.
      return await lookUp({ requestId, hostId, journal, transport });
    }
    await journal.settle(key);
    return { kind: "started", requestId, hostId, executionId };
  }
  // A refusal is an answer: it settles the reference and keeps the prompt, which the caller holds.
  await journal.settle(key);
  return { kind: "refused", requestId, hostId, reason: refusalOf(response.body) };
}

/** What the original host says became of a request whose reply was lost. */
async function lookUp(input: {
  requestId: string;
  hostId: string;
  journal: NewRunJournal;
  transport: NewRunTransport;
}): Promise<NewRunSubmission> {
  const { requestId, hostId, journal, transport } = input;
  try {
    const answer = await transport.lookup(hostId, requestId);
    const executionId = executionIdOf(answer.body);
    if (answer.status === 200 && executionId !== undefined && stateOf(answer.body) === "running") {
      await journal.settle({ requestId, hostId });
      return { kind: "started", requestId, hostId, executionId };
    }
    if (answer.status === 200 && stateOf(answer.body) === "failed") {
      await journal.settle({ requestId, hostId });
      return { kind: "refused", requestId, hostId, reason: refusalOf(answer.body) };
    }
  } catch {
    // The lookup did not reach the host either. The reference stays so the next sweep asks again.
  }
  return { kind: "unknown", requestId, hostId };
}

/** The Run the host named, when its answer carries one. */
function executionIdOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const executionId = (body as { executionId?: unknown }).executionId;
  return typeof executionId === "string" && executionId.length > 0 ? executionId : undefined;
}

/** The word the host used about the request, when it used one. */
function stateOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const state = (body as { state?: unknown }).state;
  return typeof state === "string" ? state : undefined;
}

/**
 * Why the host declined, in its own words.
 *
 * `docs/host-connection-protocol.md` §Request lookup calls the recorded text the "safe error": the
 * shell shows it rather than a code, because a reader can act on the reason and not on a number.
 */
function refusalOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "The host did not accept the start.";
  const record = body as { message?: unknown; error?: unknown; code?: unknown };
  if (typeof record.message === "string" && record.message.length > 0) return record.message;
  const error = record.error;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  if (typeof record.code === "string" && record.code.length > 0) return record.code;
  return "The host did not accept the start.";
}
