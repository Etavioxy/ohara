import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ObservationSocket,
  type ObservationTransport,
  type ServerFrame,
} from "../../../app/link/observation-socket.js";

class ScriptedObservationTransport implements ObservationTransport {
  readonly sent: Record<string, unknown>[] = [];
  #message: ((frame: ServerFrame) => void) | undefined;
  #close: (() => void) | undefined;
  #error: ((error: Error) => void) | undefined;

  send(frame: Record<string, unknown>): void {
    this.sent.push(frame);
  }

  close(): void {}

  onMessage(listener: (frame: ServerFrame) => void): void {
    this.#message = listener;
  }

  onClose(listener: () => void): void {
    this.#close = listener;
  }

  onError(listener: (error: Error) => void): void {
    this.#error = listener;
  }

  receive(frame: ServerFrame): void {
    this.#message?.(frame);
  }

  disconnect(): void {
    this.#close?.();
  }

  fail(): void {
    this.#error?.(new Error("scripted transport failure"));
  }
}

/**
 * Every socket this file opened, so a failed expectation cannot leave one connected.
 *
 * `docs/testing/AGENTS.md` §Fixtures own their resources: removal happens "on every exit path, including setup
 * failure". A socket closed after the assertions is closed only when the case reaches that line, and a socket
 * left live keeps its reconnection timer — under fake timers that is a timer the next case inherits.
 */
const sockets: ObservationSocket[] = [];

function openSocket(options: ConstructorParameters<typeof ObservationSocket>[0]): ObservationSocket {
  const socket = new ObservationSocket(options);
  sockets.push(socket);
  return socket;
}

afterEach(() => {
  // `close()` is idempotent, so a case that already closed its socket is unaffected.
  for (const socket of sockets.splice(0)) socket.close();
  vi.useRealTimers();
});

describe("ObservationSocket reconnection", () => {
  it("sends an attachment requested during authentication exactly once", () => {
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({
      open: () => transport,
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test", "token");

    socket.attach("run-1");
    transport.receive({ type: "authenticated", principalId: "user-1" });

    expect(transport.sent.filter((frame) => frame["type"] === "attach")).toEqual([
      { type: "attach", requestId: "attach-run-1", runId: "run-1" },
    ]);
    socket.close();
  });

  it("re-states the reader's selection after reconnecting", async () => {
    // Interest is live state that ends with the connection. A socket that
    // reauthenticates and reattaches but never restates its selection would leave
    // the reader reading an execution it is no longer a recipient for.
    vi.useFakeTimers();
    const transports: ScriptedObservationTransport[] = [];
    const socket = openSocket({
      open: () => {
        const transport = new ScriptedObservationTransport();
        transports.push(transport);
        return transport;
      },
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test", "token");
    const first = transports[0]!;
    first.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("run-1");
    socket.select("run-1", "child-1", true);
    first.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });

    first.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = transports[1]!;
    second.receive({ type: "authenticated", principalId: "user-1" });
    socket.close();
    vi.useRealTimers();

    // The restated selection is a new request, so it carries its own identity
    // rather than reusing the one the first connection used: an answer naming a
    // request the host no longer holds would answer nothing.
    expect(second.sent).toContainEqual({
      type: "select", requestId: expect.stringMatching(/^select-\d+$/), runId: "run-1",
      executionId: "child-1", presentationInterest: true,
    });
    expect(second.sent.find((frame) => frame["type"] === "select")?.["requestId"])
      .not.toBe(first.sent.find((frame) => frame["type"] === "select")?.["requestId"]);
  });

  it("does not restate a selection under a run it was not made in", () => {
    // A selection names an execution inside one run. Restating it under another
    // run would ask the host about an execution that run does not contain, and
    // the answer would be a refusal of a request the reader never made — the
    // reader attached to the new run would simply have no recipient.
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({ open: () => transport, reconnectDelayMs: 1_000 });
    socket.connect("http://host.test", "token");
    transport.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("run-1");
    socket.select("run-1", "child-1", true);
    transport.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    transport.sent.length = 0;

    socket.attach("run-2");
    transport.receive({ type: "snapshot", runId: "run-2", cursor: "cursor-2", state: {} });

    expect(transport.sent.filter((frame) => frame["type"] === "select")).toEqual([]);
    socket.close();
  });

  it("restates the selection when the host requires a reset", () => {
    // A reset replaces the authority the cursor was bound to, so the client
    // reattaches without one. The selection belongs to the subscription that
    // attach restates, and the host has already forgotten the old one.
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({ open: () => transport, reconnectDelayMs: 1_000 });
    socket.connect("http://host.test", "token");
    transport.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("run-1");
    socket.select("run-1", "child-1", true);
    transport.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    transport.sent.length = 0;

    transport.receive({ type: "reset_required", runId: "run-1" });

    expect(transport.sent).toEqual([
      { type: "attach", requestId: "attach-run-1", runId: "run-1" },
      {
        type: "select", requestId: expect.stringMatching(/^select-\d+$/), runId: "run-1",
        executionId: "child-1", presentationInterest: true,
      },
    ]);
    socket.close();
  });

  it("drops a refused cursor and reattaches to the current run", () => {
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({
      open: () => transport,
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test", "token");
    transport.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("run-1");
    transport.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    const framesBeforeReset = transport.sent.length;

    transport.receive({ type: "reset_required", runId: "run-1" });

    expect(transport.sent).toHaveLength(framesBeforeReset + 1);
    expect(transport.sent.at(-1)).toEqual({ type: "attach", requestId: "attach-run-1", runId: "run-1" });
    socket.close();
  });

  it("reattaches with the latest cursor carried by the frame stream", async () => {
    vi.useFakeTimers();
    const transports: ScriptedObservationTransport[] = [];
    const socket = openSocket({
      open: () => {
        const transport = new ScriptedObservationTransport();
        transports.push(transport);
        return transport;
      },
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test", "token");
    const first = transports[0]!;
    first.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("run-1");
    first.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    first.receive({ type: "event", runId: "run-1", cursor: "cursor-2", event: {} });
    first.receive({ type: "caught_up", runId: "run-1", cursor: "cursor-3" });

    first.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = transports[1]!;
    second.receive({ type: "authenticated", principalId: "user-1" });

    expect(second.sent).toContainEqual({
      type: "attach", requestId: "attach-run-1", runId: "run-1", cursor: "cursor-3",
    });
    socket.close();
  });

  it("adopts the run identity the host normalized the attachment to", async () => {
    // An attachment may name any execution in a run, and the host answers with
    // the run it normalized to. Keeping the name the client sent would leave it
    // resolving every frame against an identity the host never sends.
    vi.useFakeTimers();
    const transports: ScriptedObservationTransport[] = [];
    const socket = openSocket({
      open: () => {
        const transport = new ScriptedObservationTransport();
        transports.push(transport);
        return transport;
      },
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test", "token");
    const first = transports[0]!;
    first.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("child-1");
    first.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    first.receive({ type: "event", runId: "run-1", cursor: "cursor-2", event: {} });

    first.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = transports[1]!;
    second.receive({ type: "authenticated", principalId: "user-1" });

    // The cursor the frames carried is the one the reattachment resumes from,
    // which is only true if those frames were matched to this connection.
    expect(second.sent).toContainEqual({
      type: "attach", requestId: "attach-run-1", runId: "run-1", cursor: "cursor-2",
    });
    socket.close();
    vi.useRealTimers();
  });

  it("restates the selection under the run the host named", () => {
    // A selection names an execution inside a run, and the reader states it
    // under the run the workspace shows — the one the snapshot named. A socket
    // still holding the execution it attached to would compare the two and
    // decide the selection was made elsewhere, restating nothing.
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({ open: () => transport, reconnectDelayMs: 1_000 });
    socket.connect("http://host.test", "token");
    transport.receive({ type: "authenticated", principalId: "user-1" });
    socket.attach("child-1");
    transport.receive({ type: "snapshot", runId: "run-1", cursor: "cursor-1", state: {} });
    socket.select("run-1", "execution-2", true);
    transport.sent.length = 0;

    transport.receive({ type: "reset_required", runId: "run-1" });

    expect(transport.sent.filter((frame) => frame["type"] === "select")).toEqual([
      {
        type: "select", requestId: expect.stringMatching(/^select-\d+$/), runId: "run-1",
        executionId: "execution-2", presentationInterest: true,
      },
    ]);
    socket.close();
  });

  it("reports a transport failure as offline rather than as a closure", async () => {
    // An error is not a closure: the socket says the connection is offline
    // instead of scheduling a reconnect, so a caller can tell a transport that
    // failed from a link that was merely dropped.
    const transport = new ScriptedObservationTransport();
    const socket = openSocket({ open: () => transport, reconnectDelayMs: 1_000 });
    socket.connect("http://host.test", "token");
    const frames = socket.frames()[Symbol.asyncIterator]();

    transport.receive({ type: "authenticated", principalId: "user-1" });
    transport.fail();

    // The stream is ended here rather than read until the frame the check wants,
    // so what it reports is compared as a whole: a socket that announced one
    // state fewer fails the assertion below instead of waiting for a frame that
    // will never arrive.
    await frames.return?.(undefined);
    const seen: ServerFrame[] = [];
    for (;;) {
      const next = await frames.next();
      if (next.done === true) break;
      seen.push(next.value);
    }
    expect(seen).toEqual([
      { type: "connection", state: "live" },
      { type: "authenticated", principalId: "user-1" },
      { type: "connection", state: "offline" },
    ]);
    socket.close();
  });
  it("connects without a token when the shell attaches the bearer itself", () => {
    // `docs/desktop-app.md` §Credentials on ordinary requests: the renderer holds no credential, and the
    // shell attaches the bearer to its observation connection. A socket that required a token would
    // report "connecting" forever under the desktop, because there is no token for the renderer to pass.
    const transport = new ScriptedObservationTransport();
    const opened: string[] = [];
    const socket = openSocket({
      open: (origin) => {
        opened.push(origin);
        return transport;
      },
      reconnectDelayMs: 1_000,
    });
    socket.connect("http://host.test");

    // No `authenticate` frame: the host resolves the identity from the upgrade's own header and states it.
    expect(transport.sent).toEqual([]);
    transport.receive({ type: "authenticated", principalId: "host-user" });
    socket.attach("run-1");

    expect(opened).toEqual(["http://host.test"]);
    expect(transport.sent.filter((frame) => frame["type"] === "attach")).toHaveLength(1);
    socket.close();
  });
});
