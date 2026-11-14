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
  | { kind: "fork"; executionId: string; checkpointId: string; question: string };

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

  stop(target: ControlTarget): Promise<ControlOutcome> {
    return this.#submit({ kind: "stop", executionId: target.executionId }, target.expectedRevision);
  }

  resume(target: ControlTarget & { checkpointId: string }): Promise<ControlOutcome> {
    return this.#submit(
      { kind: "resume", executionId: target.executionId, checkpointId: target.checkpointId },
      target.expectedRevision,
    );
  }

  fork(target: ControlTarget & { checkpointId: string; question: string }): Promise<ControlOutcome> {
    return this.#submit(
      { kind: "fork", executionId: target.executionId, checkpointId: target.checkpointId, question: target.question },
      target.expectedRevision,
    );
  }

  /** Reads what became of a submission, so a lost response is not a lost action. */
  async reconcile(requestId: string): Promise<ControlOutcome> {
    const response = await this.#transport.request(`/api/requests/${encodeURIComponent(requestId)}`, { method: "GET" });
    return outcomeOf(response);
  }

  async #submit(action: ControlAction, expectedRevision: number): Promise<ControlOutcome> {
    const response = await this.#transport.request("/api/requests", {
      method: "POST",
      body: JSON.stringify({ requestId: this.#newRequestId(), expectedRevision, action }),
    });
    return outcomeOf(response);
  }
}

function outcomeOf(response: { status: number; body: unknown }): ControlOutcome {
  if (response.status !== 200 && response.status !== 202) {
    const code = typeof response.body === "object" && response.body !== null && "code" in response.body
      ? String((response.body as { code: unknown }).code)
      : "control_failed";
    throw new Error(code);
  }
  if (typeof response.body !== "object" || response.body === null) throw new Error("control_response_malformed");
  const body = response.body as Record<string, unknown>;
  const requestId = body["requestId"];
  const state = body["state"];
  const revision = body["revision"];
  if (typeof requestId !== "string" || typeof state !== "string" || typeof revision !== "number") {
    throw new Error("control_response_malformed");
  }
  return { requestId, state, revision };
}
