/**
 * The observation transport.
 *
 * Owns the WebSocket connection, reconnection and the frame stream. It does not
 * hold projection state: a caller feeds frames into `ProjectionStore`, which is
 * the only place a frame changes what the workspace shows.
 *
 * Reconnection re-authenticates before replay, because a token-bearing frame is
 * never reused across a new connection.
 */

export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

export interface ServerFrame {
  type:
    | "authenticated"
    | "snapshot"
    | "event"
    | "delta"
    | "caught_up"
    | "reset_required"
    | "error"
    /** The transport's own state, so a recorded frame sequence replays it. */
    | "connection";
  [key: string]: unknown;
}

export interface ObservationSocketOptions {
  /** Opens a WebSocket for `origin`; injected so tests drive frames without a network. */
  open(origin: string, token: string | undefined): ObservationTransport;
  /** Reconnect delay in milliseconds, taken from connection configuration. */
  reconnectDelayMs: number;
}

/** The minimal transport surface the socket needs. */
export interface ObservationTransport {
  send(frame: Record<string, unknown>): void;
  close(): void;
  onMessage(listener: (frame: ServerFrame) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (error: Error) => void): void;
}

export class ObservationSocket {
  readonly #options: ObservationSocketOptions;
  #transport: ObservationTransport | undefined;
  #origin: string | undefined;
  #token: string | undefined;
  /**
   * The run this connection holds.
   *
   * Set by the caller's attachment and then replaced by the run the host
   * normalized it to, so the value is always the one every frame carries. The
   * selection is compared against this value, which is why adopting it matters
   * beyond matching frames.
   */
  #runId: string | undefined;
  #cursor: string | undefined;
  /**
   * The selection the reader last stated.
   *
   * Interest is live state: the host forgets it when the connection ends, so a
   * reattached socket restates it rather than leaving the reader reading an
   * execution it is no longer a recipient for.
   */
  #selection: { runId: string; executionId: string; presentationInterest: boolean } | undefined;
  /** How many selections this socket has stated, so each request has its own identity. */
  #selectRequests = 0;
  #state: ConnectionState = "offline";
  #listeners = new Set<(frame: ServerFrame) => void>();
  #closed = false;

  constructor(options: ObservationSocketOptions) {
    this.#options = options;
  }

  /**
   * Connects, and authenticates when there is a token to present.
   *
   * `docs/desktop-app.md` §Credentials on ordinary requests: the desktop's renderer "holds no credential
   * and reads no token from its own storage" — the shell attaches the bearer to the request, so there is
   * no token here and no frame to compose. A missing token is therefore not a refused connection: the host
   * resolves the identity from the upgrade's own header and states it, and this socket reads that
   * `authenticated` frame like any other. The token is never placed in a URL in either lane.
   */
  connect(origin: string, token?: string): void {
    this.#origin = origin;
    this.#token = token;
    this.#closed = false;
    this.#setState("connecting");
    this.#openTransport();
  }

  /** Attaches to a run, optionally resuming from a cursor. */
  attach(runId: string, cursor?: string): void {
    this.#runId = runId;
    this.#cursor = cursor;
    if (this.#state === "live") this.#sendAttach();
  }

  /**
   * States the subscription and, with it, the reader's selection.
   *
   * Selection belongs to a subscription, so the host holds it only while one
   * exists: every path that states a subscription states the selection too.
   * Sending the attach alone would leave a reattached reader reading a run whose
   * presentations are addressed to nobody.
   */
  #sendAttach(): void {
    const runId = this.#runId;
    if (runId === undefined) return;
    const cursor = this.#cursor;
    this.#transport?.send({
      type: "attach", requestId: `attach-${runId}`, runId, ...(cursor === undefined ? {} : { cursor }),
    });
    this.#sendSelection(runId);
  }

  detach(runId: string): void {
    this.#transport?.send({ type: "detach", runId });
    if (this.#runId === runId) {
      this.#runId = undefined;
      this.#cursor = undefined;
    }
  }

  select(runId: string, executionId: string, presentationInterest: boolean): void {
    // The request identity is what lets the host's answer stay attached to this
    // selection instead of reading as a refusal of the run.
    this.#selection = { runId, executionId, presentationInterest };
    this.#sendSelection(runId);
  }

  #sendSelection(runId: string): void {
    const selection = this.#selection;
    if (selection === undefined || selection.runId !== runId) return;
    this.#selectRequests += 1;
    this.#transport?.send({
      type: "select",
      // One identity per request, not one per execution: claiming and later
      // withdrawing the same execution are two requests, and an answer that
      // named the execution could not say which of them it refused.
      requestId: `select-${this.#selectRequests}`,
      runId,
      executionId: selection.executionId,
      presentationInterest: selection.presentationInterest,
    });
  }

  close(): void {
    this.#closed = true;
    this.#transport?.close();
    this.#transport = undefined;
    this.#setState("offline");
  }

  /** The frame stream. Frames are delivered in arrival order. */
  frames(): AsyncIterable<ServerFrame> {
    const listeners = this.#listeners;
    const queue: ServerFrame[] = [];
    let resolveNext: ((frame: IteratorResult<ServerFrame>) => void) | undefined;
    let done = false;

    const listener = (frame: ServerFrame): void => {
      if (resolveNext !== undefined) {
        const resolve = resolveNext;
        resolveNext = undefined;
        resolve({ value: frame, done: false });
        return;
      }
      queue.push(frame);
    };
    listeners.add(listener);

    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (queue.length > 0) {
            return Promise.resolve({ value: queue.shift()!, done: false });
          }
          if (done) return Promise.resolve({ value: undefined, done: true });
          return new Promise<IteratorResult<ServerFrame>>((resolve) => {
            resolveNext = resolve;
          });
        },
        return: () => {
          done = true;
          listeners.delete(listener);
          return Promise.resolve({ value: undefined, done: true });
        },
      }),
    };
  }

  #openTransport(): void {
    const origin = this.#origin;
    const token = this.#token;
    // Only the origin is required: under the shell there is no token, and a socket that treated its
    // absence as "nothing to connect to" would never open the live connection at all.
    if (origin === undefined) return;

    const transport = this.#options.open(origin, token);
    this.#transport = transport;

    transport.onMessage((frame) => {
      // The attachment may name any execution in a run, and the host answers
      // with the run it normalized to. The snapshot is that answer, so it is
      // where this connection adopts the identity every later frame carries:
      // keeping the name the caller sent would leave every frame to be resolved
      // against a value the host never sends.
      if (frame.type === "snapshot" && typeof frame["runId"] === "string") {
        this.#runId = frame["runId"];
      }
      if (typeof frame["runId"] === "string" && frame["runId"] === this.#runId) {
        if (
          (frame.type === "snapshot" || frame.type === "event" || frame.type === "caught_up")
          && typeof frame["cursor"] === "string"
        ) {
          this.#cursor = frame["cursor"];
        }
        if (frame.type === "reset_required") {
          // The cursor was bound to authority the reset replaced, so the
          // subscription is restated without it and the selection with it.
          this.#cursor = undefined;
          this.#sendAttach();
        }
      }
      if (frame.type === "authenticated") {
        this.#setState("live");
        this.#sendAttach();
      }
      for (const listener of this.#listeners) listener(frame);
    });

    transport.onClose(() => {
      if (this.#closed) return;
      this.#setState("reconnecting");
      setTimeout(() => {
        if (!this.#closed) this.#openTransport();
      }, this.#options.reconnectDelayMs);
    });

    transport.onError(() => {
      this.#setState("offline");
    });

    // A token-bearing frame is the browser's lane. The desktop has none, and the host answers an
    // `authenticate` with an empty token by closing the connection.
    if (token !== undefined) transport.send({ type: "authenticate", token });
  }

  /**
   * Records the transport state and emits it as a frame.
   *
   * The state travels through the frame stream so the projection has one entry
   * point and a recorded sequence replays the same connection state. There is no
   * second accessor: a caller that wants the connection state reads it from the
   * projection, which is where the frame lands.
   */
  #setState(state: ConnectionState): void {
    if (this.#state === state) return;
    this.#state = state;
    const frame: ServerFrame = { type: "connection", state };
    for (const listener of this.#listeners) listener(frame);
  }
}
