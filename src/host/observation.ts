/**
 * Serves the observation WebSocket.
 *
 * The endpoint emits frames; it does not project. Projection happens once, on
 * the client, so a recorded frame sequence replays to the same view model.
 *
 * A connection must authenticate before any run ID is accepted, and the upgrade
 * checks Origin first. Attach captures a database high-water position and
 * installs a live buffer, so no event can fall between snapshot and
 * subscription.
 */

import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { CursorCodec } from "../storage/cursor.js";
import type { ExecutionStore } from "../storage/execution-store.js";

export interface ObservationEndpointOptions {
  server: Server;
  store: ExecutionStore;
  cursors: CursorCodec;
  /** The origin the host actually bound, used for the upgrade check. */
  origin: string;
  /** Resolves the principal for a bearer token; undefined means unauthenticated. */
  authenticate(token: string): string | undefined;
  /** Reports whether a principal may observe a run. */
  authorize(principalId: string, runId: string): boolean;
  /** The authorization revision a cursor is bound to. */
  authorizationRevisionOf(principalId: string): string;
}

interface Connection {
  principalId?: string;
  runId?: string;
  buffer: unknown[];
  attached: boolean;
}

export class ObservationEndpoint {
  readonly #options: ObservationEndpointOptions;
  readonly #server: WebSocketServer;
  readonly #connections = new Map<WebSocket, Connection>();

  constructor(options: ObservationEndpointOptions) {
    this.#options = options;
    this.#server = new WebSocketServer({ noServer: true });
    options.server.on("upgrade", (request, socket, head) => {
      if (!this.#acceptUpgrade(request)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      this.#server.handleUpgrade(request, socket, head, (ws) => {
        this.#server.emit("connection", ws, request);
      });
    });
    this.#server.on("connection", (ws) => this.#onConnection(ws));
  }

  /** Closes every connection and the upgrade listener. */
  async close(): Promise<void> {
    for (const ws of this.#connections.keys()) ws.close();
    this.#connections.clear();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** Pushes a durable event to every connection observing its run. */
  publish(runId: string, event: unknown): void {
    for (const [ws, connection] of this.#connections) {
      if (connection.runId !== runId) continue;
      if (!connection.attached) {
        connection.buffer.push(event);
        continue;
      }
      ws.send(JSON.stringify({ type: "event", runId, event }));
    }
  }

  #acceptUpgrade(request: IncomingMessage): boolean {
    if (request.headers.origin !== this.#options.origin) return false;
    const host = request.headers.host;
    if (host === undefined) return false;
    const hostname = host.split(":")[0] ?? "";
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  }

  #onConnection(ws: WebSocket): void {
    const connection: Connection = { buffer: [], attached: false };
    this.#connections.set(ws, connection);

    ws.on("message", (raw) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        ws.send(JSON.stringify({ type: "error", code: "malformed_frame", message: "the frame is not JSON" }));
        return;
      }
      this.#onFrame(ws, connection, frame);
    });

    ws.on("close", () => {
      this.#connections.delete(ws);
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
      case "detach":
        connection.runId = undefined;
        connection.attached = false;
        connection.buffer = [];
        return;
      case "select":
        return;
      default:
        ws.send(JSON.stringify({ type: "error", code: "unknown_frame", message: "unknown frame type" }));
    }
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

    if (typeof cursor === "string") {
      try {
        this.#options.cursors.decode(cursor, {
          principalId: connection.principalId!,
          rootRunId: runId,
          authorizationRevision: this.#options.authorizationRevisionOf(connection.principalId!),
        });
      } catch {
        ws.send(JSON.stringify({ type: "reset_required", runId }));
        return;
      }
    }

    connection.runId = runId;
    connection.attached = true;

    const snapshot = this.#snapshotOf(runId);
    ws.send(
      JSON.stringify({
        type: "snapshot",
        runId,
        cursor: this.#options.cursors.encode({
          principalId: connection.principalId!,
          rootRunId: runId,
          authorizationRevision: this.#options.authorizationRevisionOf(connection.principalId!),
          sequence: highWater,
        }),
        state: snapshot,
      }),
    );

    for (const event of connection.buffer) {
      ws.send(JSON.stringify({ type: "event", runId, event }));
    }
    connection.buffer = [];

    ws.send(
      JSON.stringify({
        type: "caught_up",
        runId,
        cursor: this.#options.cursors.encode({
          principalId: connection.principalId!,
          rootRunId: runId,
          authorizationRevision: this.#options.authorizationRevisionOf(connection.principalId!),
          sequence: this.#options.store.highWaterSequence(),
        }),
      }),
    );
  }

  #snapshotOf(runId: string): unknown {
    const execution = this.#options.store.readExecution(runId);
    return {
      executions:
        execution === undefined
          ? []
          : [
              {
                id: execution.id,
                role: execution.role,
                ...(execution.parentId === undefined ? {} : { parentId: execution.parentId }),
                generation: execution.activeGeneration,
                state: execution.state,
                revision: execution.revision,
              },
            ],
      checkpoints: [],
      presentationRefs: [],
    };
  }
}
