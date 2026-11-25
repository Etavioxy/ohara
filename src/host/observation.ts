/**
 * Serves the observation WebSocket.
 *
 * The endpoint emits frames; it does not project. Projection happens once, on
 * the client, so a recorded frame sequence replays to the same view model.
 *
 * A connection must authenticate before any run ID is accepted, and the upgrade
 * checks Origin first. Attach captures a database high-water position, sends the
 * snapshot, and only then marks the connection attached: while it is not
 * attached, `publish` buffers, so an event published during attach cannot arrive
 * ahead of the snapshot it belongs after.
 */

import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { CursorCodec } from "../storage/cursor.js";
import type { ExecutionStore } from "../storage/execution-store.js";
import type { RunSnapshot } from "./run-observation-reader.js";
import type { WorkspaceEvent } from "./observation-events.js";
import { exceedsBacklogLimit, type ConnectionLimits } from "./connection-limits.js";

export interface SequencedWorkspaceEvent {
  sequence: number;
  event: WorkspaceEvent;
}

export interface ObservationEndpointOptions {
  server: Server;
  store: ExecutionStore;
  cursors: CursorCodec;
  /** The origin the host actually bound, used for the upgrade check. */
  origin: string;
  /**
   * The origin decision, when the host has one to share.
   *
   * `docs/host-connection-protocol.md` §Discovery and trust: "An observation connection runs
   * the same decision at upgrade". A host that enrolled a client origin admits its HTTP
   * requests, so it must admit that origin's upgrade too — otherwise the browser loads the
   * workspace and its live connection is refused, which reads as a host that broke. Absent
   * means the endpoint answers for its own origin alone, which is what a harness wants.
   */
  originTrust?: { admits(origin: string | undefined): boolean };
  /** Resolves the principal for a bearer token; undefined means unauthenticated. */
  authenticate(token: string): string | undefined;
  /** Reports whether a principal may observe a run. */
  authorize(principalId: string, runId: string): boolean;
  /** The authorization revision a cursor is bound to. */
  authorizationRevisionOf(principalId: string): string;
  /**
   * Reads authorized domain facts.
   *
   * Required: a host that cannot answer with authorized facts must refuse the
   * attachment, not fall back to an unfiltered snapshot. An optional reader
   * would make the unfiltered path the default for every host that forgot it.
   */
  readSnapshot(principalId: string, runId: string): RunSnapshot | undefined;
  /** Reads authorized events after a confirmed cursor, through the attach high-water mark. */
  readEvents(
    principalId: string,
    runId: string,
    afterSequence: number,
    throughSequence: number,
  ): SequencedWorkspaceEvent[] | undefined;
  /**
   * The run an attached identity belongs to.
   *
   * An attachment may name any execution in a run, and the host normalizes it
   * to the run before storing anything: the run is the unit of observation, so
   * the snapshot, every event, every cursor and `caught_up` carry one identity.
   * Required for the same reason `readSnapshot` is — a host that omitted it
   * would key the connection by the execution and deliver a snapshot followed
   * by silence, which is invisible until someone attaches to a child.
   */
  rootRunOf(executionOrRunId: string): string;
  /**
   * The limits this endpoint holds a connection to.
   *
   * Required rather than defaulted: an omitted ceiling is the unbounded one, so
   * a host that forgot it would accept unidentified sockets, unbounded frames
   * and an unbounded attach buffer without ever deciding to.
   */
  limits: ConnectionLimits;
}

interface Connection {
  /**
   * The identity the host issued for this session.
   *
   * A recipient is a session, not a principal, so this is what names one
   * reader. Two connections of one principal hold two identities, which is why
   * a caller cannot substitute a principal for one.
   */
  connectionId: string;
  principalId?: string;
  /**
   * The run this connection observes.
   *
   * One identity, not two: an attachment may name any execution in the run, and
   * the host normalizes it here before anything is stored. Every frame the
   * connection receives carries this value, so no frame has to be resolved
   * against a second identity.
   */
  runId?: string;
  buffer: SequencedWorkspaceEvent[];
  /** Bytes the buffered events will occupy once they are sent. */
  bufferedBytes: number;
  attached: boolean;
  /**
   * The execution this connection's reader is focused on, if it said so.
   *
   * Selection does not change the subscription: it records which execution the
   * view is reading, which is what a presentation targets. It is kept per
   * connection because two views of one run select different executions.
   */
  selectedExecutionId?: string;
  /**
   * Whether this reader is currently observing its selection.
   *
   * Two facts, not one: selection is what the view is reading, interest is
   * whether a presentation may target it. A reader that stops observing keeps
   * reading, so withdrawing interest must not erase the selection it withdrew
   * interest in.
   */
  observingSelection?: boolean;
  /** The deadline to identify itself; cleared once it has. */
  authenticationTimer?: ReturnType<typeof setTimeout>;
}

export class ObservationEndpoint {
  readonly #options: ObservationEndpointOptions;
  readonly #server: WebSocketServer;
  readonly #connections = new Map<WebSocket, Connection>();
  readonly #onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

  constructor(options: ObservationEndpointOptions) {
    this.#options = options;
    this.#server = new WebSocketServer({ noServer: true, maxPayload: options.limits.maxFrameBytes });
    this.#onUpgrade = (request, socket, head) => {
      const refusal = this.#refuseUpgrade(request);
      if (refusal !== undefined) {
        socket.write(`HTTP/1.1 ${refusal === "unauthorized" ? "401 Unauthorized" : "403 Forbidden"}\r\n\r\n`);
        socket.destroy();
        return;
      }
      this.#server.handleUpgrade(request, socket, head, (ws) => {
        this.#server.emit("connection", ws, request);
      });
    };
    options.server.on("upgrade", this.#onUpgrade);
    // The request travels with the connection because the upgrade is where a native client proves
    // itself: it carries `Authorization`, and the renderer behind the desktop shell never holds the token
    // a frame would need.
    this.#server.on("connection", (ws: WebSocket, request: IncomingMessage) => this.#onConnection(ws, request));
  }

  /**
   * Closes every connection and removes the upgrade listener.
   *
   * The listener is kept so it can be removed: leaving it registered would let an
   * upgrade reach a closed server after shutdown.
   */
  async close(): Promise<void> {
    this.#options.server.off("upgrade", this.#onUpgrade);
    for (const ws of this.#connections.keys()) ws.close();
    this.#connections.clear();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** Pushes a durable event to every connection observing its run. */
  publish(runId: string, sequenced: SequencedWorkspaceEvent): void {
    for (const [ws, connection] of this.#connections) {
      // A connection is matched by the run it observes. The identity it named
      // was normalized to this value at attach, so there is nothing to resolve.
      if (connection.runId !== runId) continue;
      if (!connection.attached) {
        // A connection that has not finished attaching holds its events here.
        // The same ceiling bounds it, so a viewer that never completes its
        // attach cannot grow the host's memory without limit.
        // The bytes charged are the size of the frame this connection would have
        // been sent, so the unit is the same as the one the ceiling names.
        // Charging only the event would let one ceiling mean two different
        // sizes, and a burst of small events would be charged as if it were one
        // of them.
        connection.buffer.push(sequenced);
        connection.bufferedBytes += Buffer.byteLength(JSON.stringify(this.#eventFrame(connection, sequenced)));
        if (exceedsBacklogLimit(connection.bufferedBytes, this.#options.limits)) {
          this.#releaseBuffer(connection);
          ws.close();
        }
        continue;
      }
      // A viewer that stopped draining is not allowed to grow the host's memory
      // without bound. Past the ceiling the socket closes and the viewer catches
      // up from its cursor, so the agent never waits for it.
      if (exceedsBacklogLimit(ws.bufferedAmount, this.#options.limits)) {
        ws.close();
        continue;
      }
      this.#sendEvent(ws, connection, sequenced);
    }
  }

  /**
   * The reader identities observing one execution.
   *
   * A recipient is a session, so these are connection identities rather than
   * principals: two readers of one principal are two recipients, and merging
   * them would have to choose which of the two a presentation is for. Only
   * attached readers are reported, so every identity this issues names a
   * connection that was alive when it was asked for.
   *
   * Reported in the order the connections were made, which is the order a
   * caller can rely on without the identities having to be comparable.
   */
  observingRecipientsOf(executionId: string): string[] {
    return [...this.#connections.values()]
      .filter((connection) => connection.attached
        && connection.selectedExecutionId === executionId
        && connection.observingSelection === true)
      .map((connection) => connection.connectionId);
  }

  /**
   * Discards what an attachment has buffered, and the byte count that summarizes
   * it.
   *
   * The two describe one attachment and are only ever meaningful together: a
   * reset that leaves the count behind charges the next attachment for events it
   * never held, and the ceiling then closes a viewer that crossed nothing.
   */
  #releaseBuffer(connection: Connection): void {
    connection.buffer = [];
    connection.bufferedBytes = 0;
  }

  /**
   * Ends what the reader is reading.
   *
   * The two fields describe one reading position and are only meaningful
   * together: a selection left behind without its interest would name an
   * execution nobody observes, and an interest left behind without its selection
   * would address a presentation to nothing. Detach and a move to another run are
   * the two ways a reading position ends, so they end it the same way.
   */
  #clearSelection(connection: Connection): void {
    connection.selectedExecutionId = undefined;
    connection.observingSelection = undefined;
  }

  #sendEvent(ws: WebSocket, connection: Connection, sequenced: SequencedWorkspaceEvent): void {
    ws.send(JSON.stringify(this.#eventFrame(connection, sequenced)));
  }

  /**
   * Ends an attachment attempt the host cannot answer with authorized facts.
   *
   * The connection is left exactly as it was before the attempt: no run, no
   * buffered events, nothing for a later publish to match. Stated once because
   * both attach paths refuse, and a path that reset half of it would leave the
   * next attachment charged for events it never held.
   */
  #refuseObservation(ws: WebSocket, connection: Connection): void {
    connection.runId = undefined;
    this.#releaseBuffer(connection);
    ws.send(JSON.stringify({ type: "error", code: "observation_unavailable", message: "The run observation is unavailable." }));
  }

  /**
   * The frame one event becomes for one connection.
   *
   * Stated once because two callers need the same bytes: sending it, and
   * charging it against the backlog ceiling before the connection is attached.
   */
  #eventFrame(connection: Connection, sequenced: SequencedWorkspaceEvent): Record<string, unknown> {
    const rootRunId = connection.runId!;
    return {
      type: "event",
      runId: rootRunId,
      cursor: this.#cursorFor(connection, sequenced.sequence),
      event: sequenced.event,
    };
  }

  /**
   * The cursor one connection is at a given sequence.
   *
   * One function because a cursor is four facts joined under two rules — the
   * principal and the run address it, the authorization revision makes a stale one
   * refusable — and the three frames that carry one (`event`, `snapshot`,
   * `caught_up`) differ only in the sequence. Three copies is how a field added to
   * the encoding reaches two frames and silently not the third.
   */
  #cursorFor(connection: Connection, sequence: number): string {
    const rootRunId = connection.runId!;
    return this.#options.cursors.encode({
      principalId: connection.principalId!,
      rootRunId,
      authorizationRevision: this.#options.authorizationRevisionOf(connection.principalId!),
      sequence,
    });
  }

  /**
   * Whether this upgrade may become a connection, and if not, why.
   *
   * `docs/desktop-app.md` §Credentials on ordinary requests: "Every HTTP request and observation
   * connection between it and the host has Authorization attached by the shell." The renderer behind the
   * shell therefore holds no token to send in an `authenticate` frame, so the header is where it proves
   * itself — and a presented credential that cannot be honoured refuses the upgrade rather than opening a
   * connection every later frame is rejected on. A request with no header is admitted and waits for its
   * frame, which is what the browser lane does.
   */
  #refuseUpgrade(request: IncomingMessage): "forbidden" | "unauthorized" | undefined {
    if (!this.#originAdmits(request)) return "forbidden";
    const header = request.headers.authorization;
    if (header === undefined) return undefined;
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || token === undefined) return "unauthorized";
    return this.#options.authenticate(token) === undefined ? "unauthorized" : undefined;
  }

  #originAdmits(request: IncomingMessage): boolean {
    // The same decision the HTTP surface makes, when the host shared one: an enrolled client
    // origin was admitted there, so refusing its upgrade here would be a different answer to the
    // same question. `docs/host-connection-protocol.md` §Discovery and trust has a refused upgrade
    // "establish no connection" and return no authentication error — the origin check is not an
    // authentication failure, so this returns false before any frame is written.
    const origin = request.headers.origin;
    if (this.#options.originTrust !== undefined) {
      if (origin === undefined || !this.#options.originTrust.admits(origin)) return false;
    } else if (origin !== this.#options.origin) {
      return false;
    }
    const host = request.headers.host;
    if (host === undefined) return false;
    const hostname = host.split(":")[0] ?? "";
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  }

  #onConnection(ws: WebSocket, request: IncomingMessage): void {
    // The upgrade's own bearer, when it carried one. Resolved here rather than in the frame path so a
    // connection that proved itself at the upgrade is usable at once: the client that sent the header
    // holds the credential for the request, not for a frame it would have to compose.
    const header = request.headers.authorization;
    const [scheme, presented] = (header ?? "").split(" ");
    const headerPrincipal = scheme === "Bearer" && presented !== undefined
      ? this.#options.authenticate(presented)
      : undefined;

    const connection: Connection = {
      // Random rather than sequential: an identity a caller may have kept is
      // never handed to a later session, so a draft published after a host
      // restart cannot name a reader that shares a number with the original.
      connectionId: randomUUID(),
      buffer: [],
      bufferedBytes: 0,
      attached: false,
      ...(headerPrincipal === undefined ? {} : { principalId: headerPrincipal }),
    };
    this.#connections.set(ws, connection);

    // A socket that never authenticates is closed on the liveness window: it is
    // the same interval a live connection has to answer within, so an
    // unidentified socket cannot outlive the proof a live one must give.
    if (headerPrincipal === undefined) {
      connection.authenticationTimer = setTimeout(() => {
        if (connection.principalId === undefined) ws.close();
      }, this.#options.limits.heartbeatMs);
      connection.authenticationTimer.unref();
    } else {
      // The identity is stated to the client, because a client that authenticated with a header has sent
      // no frame and would otherwise wait for an `authenticated` that only the frame path sends.
      ws.send(JSON.stringify({ type: "authenticated", principalId: headerPrincipal }));
    }

    ws.on("message", (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        ws.send(JSON.stringify({ type: "error", code: "malformed_frame", message: "the frame is not JSON" }));
        return;
      }
      // `JSON.parse("null")` succeeds and yields null, so the shape is checked
      // rather than asserted: reading a property off it would throw outside the
      // try and take down the message handler.
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        ws.send(JSON.stringify({ type: "error", code: "malformed_frame", message: "the frame is not an object" }));
        return;
      }
      this.#onFrame(ws, connection, parsed as Record<string, unknown>);
    });

    // A live connection proves itself by answering the host's ping within the
    // window. A transport that stops answering is closed rather than held: the
    // agent keeps running, and the viewer catches up from its cursor.
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, this.#options.limits.heartbeatMs);
    heartbeat.unref();
    ws.on("pong", () => {
      alive = true;
    });

    ws.on("close", () => {
      if (connection.authenticationTimer !== undefined) clearTimeout(connection.authenticationTimer);
      clearInterval(heartbeat);
      this.#connections.delete(ws);
    });

    // An oversized frame is rejected by the transport, which reports the failure
    // as an error on the socket. Without a listener that event reaches the
    // process as an uncaught exception, so it is handled where it is caused: the
    // frame was refused, and the connection it arrived on ends.
    ws.on("error", () => {
      ws.close();
    });
  }

  #onFrame(ws: WebSocket, connection: Connection, frame: Record<string, unknown>): void {
    if (frame["type"] === "authenticate") {
      const token = frame["token"];
      const principalId = typeof token === "string" ? this.#options.authenticate(token) : undefined;
      if (principalId === undefined) {
        ws.close();
        return;
      }
      connection.principalId = principalId;
      if (connection.authenticationTimer !== undefined) clearTimeout(connection.authenticationTimer);
      connection.authenticationTimer = undefined;
      ws.send(JSON.stringify({ type: "authenticated", principalId }));
      return;
    }

    // No run ID is accepted before authentication succeeds.
    if (connection.principalId === undefined) {
      ws.send(JSON.stringify({ type: "error", code: "unauthenticated", message: "authenticate first" }));
      return;
    }

    switch (frame["type"]) {
      case "attach":
        this.#onAttach(ws, connection, frame);
        return;
      case "detach": {
        // A detach names the run it ends, and one connection holds one
        // subscription. A view closing a run this socket is not attached to must
        // not end the subscription it does hold, or the sibling view reading that
        // run loses an attachment nobody asked to leave.
        //
        // The name is normalized before it is compared, exactly as `attach`
        // normalizes it: an attachment may name any execution in the run, so a
        // detach naming that same execution names this subscription. Comparing
        // the raw strings would accept the attach and then ignore its detach.
        const named = frame["runId"];
        if (typeof named !== "string" || this.#options.rootRunOf(named) !== connection.runId) return;
        this.#releaseBuffer(connection);
        connection.runId = undefined;
        connection.attached = false;
        this.#clearSelection(connection);
        return;
      }
      case "select":
        this.#onSelect(ws, connection, frame);
        return;
      default:
        ws.send(JSON.stringify({ type: "error", code: "unknown_frame", message: "unknown frame type" }));
    }
  }

  #onSelect(ws: WebSocket, connection: Connection, frame: Record<string, unknown>): void {
    const runId = frame["runId"];
    const executionId = frame["executionId"];
    const presentationInterest = frame["presentationInterest"];
    // A selection is a request over an established subscription, so its answer
    // names that request. The client uses the identity to keep a refused focus
    // from being read as a refusal of the run it is observing.
    const requestId = frame["requestId"];
    const answered = typeof requestId === "string" ? { requestId } : {};
    if (typeof runId !== "string" || typeof executionId !== "string" || typeof presentationInterest !== "boolean") {
      ws.send(JSON.stringify({
        ...answered, type: "error", code: "malformed_frame",
        message: "select needs a runId, executionId and presentationInterest",
      }));
      return;
    }
    if (
      connection.runId === undefined
      || runId !== connection.runId
      || !this.#options.authorize(connection.principalId!, executionId)
      || this.#options.rootRunOf(executionId) !== connection.runId
    ) {
      ws.send(JSON.stringify({
        ...answered, type: "error", code: "forbidden",
        message: "the execution is not observable in the attached run",
      }));
      return;
    }
    // Selection belongs to each client view, not to the shared subscription, so
    // it is recorded here and leaves runId, buffer, cursor and attachment alone.
    // The two facts are recorded separately: what the reader reads survives its
    // withdrawal from presentation, and interest alone says whether a
    // presentation may be offered to it. Neither fact takes part in delivery:
    // a published presentation belongs to the run that produced it, and who is
    // observing an execution is a question [presentation-harness] asks before
    // generation, not one the transport asks while sending.
    connection.selectedExecutionId = executionId;
    connection.observingSelection = presentationInterest;
  }

  #onAttach(ws: WebSocket, connection: Connection, frame: Record<string, unknown>): void {
    const runId = frame["runId"];
    if (typeof runId !== "string") {
      ws.send(JSON.stringify({ type: "error", code: "malformed_frame", message: "attach needs a runId" }));
      return;
    }
    if (!this.#options.authorize(connection.principalId!, runId)) {
      ws.send(JSON.stringify({ type: "error", code: "forbidden", message: "the run is not observable" }));
      return;
    }

    const highWater = this.#options.store.highWaterSequence();
    const cursor = frame["cursor"];
    // The attachment may name any execution in the run. It is normalized here,
    // before anything is stored, so the connection holds one identity and every
    // frame it sends carries that value.
    const rootRunId = this.#options.rootRunOf(runId);

    let afterSequence: number | undefined;
    if (typeof cursor === "string") {
      try {
        afterSequence = this.#options.cursors.decode(cursor, {
          principalId: connection.principalId!,
          rootRunId,
          authorizationRevision: this.#options.authorizationRevisionOf(connection.principalId!),
        }).sequence;
      } catch {
        ws.send(JSON.stringify({ type: "reset_required", runId: rootRunId }));
        return;
      }
    }

    // A selection names an execution inside one run, so it does not survive a
    // move to another run: the execution it names is not in the run now being
    // observed, and a presentation addressed to it would reach a reader that
    // left. Re-attaching to the same run keeps the selection the reader made.
    if (connection.runId !== rootRunId) {
      this.#clearSelection(connection);
    }
    connection.runId = rootRunId;
    connection.attached = false;
    this.#releaseBuffer(connection);

    if (afterSequence !== undefined) {
      let replay: SequencedWorkspaceEvent[] | undefined;
      try {
        replay = this.#options.readEvents(connection.principalId!, rootRunId, afterSequence, highWater);
      } catch {
        replay = undefined;
      }
      if (replay === undefined) {
        this.#refuseObservation(ws, connection);
        return;
      }
      for (const sequenced of replay) {
        this.#sendEvent(ws, connection, sequenced);
      }
    } else {
      // The snapshot is sent before the connection counts as attached. While it
      // is not attached, `publish` buffers events that belong after it.
      let snapshot: RunSnapshot | undefined;
      try {
        snapshot = this.#options.readSnapshot(connection.principalId!, rootRunId);
      } catch {
        snapshot = undefined;
      }
      if (snapshot === undefined) {
        this.#refuseObservation(ws, connection);
        return;
      }
      ws.send(JSON.stringify({
        type: "snapshot",
        runId: rootRunId,
        cursor: this.#cursorFor(connection, highWater),
        state: snapshot,
      }));
    }

    connection.attached = true;

    // Buffering was installed before the snapshot or replay was read, so an
    // event published inside that window is already in the buffer. It may also
    // be in the replay, because it was committed before the high-water read; the
    // buffer is therefore drained up to that mark only, and the rest follows in
    // order. Delivering the overlap again would repeat an event the client has.
    let delivered = highWater;
    for (const sequenced of connection.buffer) {
      if (sequenced.sequence > highWater) this.#sendEvent(ws, connection, sequenced);
      delivered = Math.max(delivered, sequenced.sequence);
    }
    this.#releaseBuffer(connection);

    ws.send(
      JSON.stringify({
        type: "caught_up",
        runId: rootRunId,
        cursor: this.#cursorFor(connection, Math.max(delivered, this.#options.store.highWaterSequence())),
      }),
    );
  }
}
