/**
 * The control client.
 *
 * Stop, resume and fork are durable host actions: the host records the request
 * before it acts, answers with acceptance, and reconciles by request identity
 * afterwards. This module submits those actions and reports acceptance as
 * acceptance — an accepted stop is not a finished one.
 *
 * The action shape is declared here rather than imported from the host, for the
 * same reason the development command is: the application reaches the host over
 * HTTP, so the wire format is an agreed contract, not a module dependency.
 */

export type ControlAction =
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | { kind: "fork"; executionId: string; checkpointId: string; question: string }
  /**
   * Sends a follow-up to one execution.
   *
   * `docs/run-lifecycle.md` §Actions: "`wake` on a running execution queues a
   * follow-up at the next delivery boundary; on a waiting execution it activates
   * work." One action covers both because the host decides which it is; a client that
   * chose between "queue" and "activate" itself would be reporting a distinction it
   * cannot see.
   */
  | { kind: "wake"; executionId: string; prompt: string };

/** What the host reports about a submitted action. */
export interface ControlOutcome {
  requestId: string;
  state: string;
  revision: number;
}

export interface ControlTransport {
  request(path: string, init: { method: string; body?: string }): Promise<{ status: number; body: unknown }>;
}

export interface ControlTarget {
  executionId: string;
  /** The revision the user was looking at; a stale one is refused, not applied. */
  expectedRevision: number;
}

export class ControlClient {
  readonly #transport: ControlTransport;
  readonly #newRequestId: () => string;

  constructor(transport: ControlTransport, options: { newRequestId?: () => string } = {}) {
    this.#transport = transport;
    this.#newRequestId = options.newRequestId ?? (() => crypto.randomUUID());
  }

  /**
   * The identity the next submission will carry.
   *
   * Exposed so a caller can record the submission before asking the host for it:
   * a reference written only after the response arrives has nothing recorded for
   * the loss the reference exists to survive. `docs/app-workspace.md`: "A
   * submission is recorded before its acceptance is presented."
   */
  newRequestId(): string {
    return this.#newRequestId();
  }

  stop(target: ControlTarget & { requestId: string }): Promise<ControlOutcome> {
    return this.#submit({ kind: "stop", executionId: target.executionId }, target.expectedRevision, target.requestId);
  }

  resume(target: ControlTarget & { checkpointId: string; requestId: string }): Promise<ControlOutcome> {
    return this.#submit(
      { kind: "resume", executionId: target.executionId, checkpointId: target.checkpointId },
      target.expectedRevision,
      target.requestId,
    );
  }

  fork(target: ControlTarget & { checkpointId: string; question: string; requestId: string }): Promise<ControlOutcome> {
    return this.#submit(
      { kind: "fork", executionId: target.executionId, checkpointId: target.checkpointId, question: target.question },
      target.expectedRevision,
      target.requestId,
    );
  }

  /**
   * Sends one follow-up.
   *
   * The prompt is sent with the action rather than as a document: `wake` carries the
   * text the host delivers, and a separate write would leave a message queued with no
   * prompt or a prompt with no message.
   */
  wake(target: ControlTarget & { prompt: string; requestId: string }): Promise<ControlOutcome> {
    return this.#submit(
      { kind: "wake", executionId: target.executionId, prompt: target.prompt },
      target.expectedRevision,
      target.requestId,
    );
  }

  /** Reads what became of a submission, so a lost response is not a lost action. */
  async reconcile(requestId: string): Promise<ControlOutcome> {
    const response = await this.#transport.request(`/api/requests/${encodeURIComponent(requestId)}`, { method: "GET" });
    return outcomeOf(response);
  }

  async #submit(action: ControlAction, expectedRevision: number, requestId: string): Promise<ControlOutcome> {
    const response = await this.#transport.request("/api/requests", {
      method: "POST",
      body: JSON.stringify({ requestId, expectedRevision, action }),
    });
    return outcomeOf(response);
  }
}

/**
 * A request the host answered with no, rather than one it never answered.
 *
 * The distinction decides what happens to the reference: a refusal is an answer and
 * settles the submission, while a transport failure is the case the reference
 * exists for. Both arrive as exceptions, so the class is what the caller branches
 * on and the host's own code is the message: a status number beside it would be
 * carried by nobody, and a message composed from one could not be shown.
 */
export class ControlRefusal extends Error {
  /**
   * The refusal's own words, when the host recorded any.
   *
   * `docs/host-connection-protocol.md` §Request lookup calls the recorded text the "safe
   * error": it is the host's account of why the action did not happen, and it is what makes a
   * refusal answerable to a reader rather than a bare code.
   */
  readonly detail?: string;

  constructor(code: string, detail?: string) {
    super(detail ?? code);
    this.name = "ControlRefusal";
    this.detail = detail;
  }
}

function outcomeOf(response: { status: number; body: unknown }): ControlOutcome {
  if (response.status !== 200 && response.status !== 202) {
    const code = typeof response.body === "object" && response.body !== null && "code" in response.body
      ? String((response.body as { code: unknown }).code)
      : "control_failed";
    throw new ControlRefusal(code);
  }
  if (typeof response.body !== "object" || response.body === null) throw new Error("control_response_malformed");
  const body = response.body as Record<string, unknown>;
  const requestId = body["requestId"];
  const state = body["state"];
  const revision = body["revision"];
  if (typeof requestId !== "string" || typeof state !== "string") {
    throw new Error("control_response_malformed");
  }
  // A refused request has no execution, so it has no revision and its answer carries the
  // refusal instead. `docs/host-connection-protocol.md` §Request lookup: lookup "returns
  // pending, completed or failed outcome, with safe error and resulting references" — a
  // client that demanded a revision here could read a refusal as a malformed answer and
  // leave the submission pending forever, which is the one thing reconcile exists to
  // prevent.
  if (state === "failed") {
    const error = body["error"];
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "rejected_action";
    const message = typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message)
      : undefined;
    throw new ControlRefusal(code, message);
  }
  if (typeof revision !== "number") throw new Error("control_response_malformed");
  return { requestId, state, revision };
}
