import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { CursorCodec } from "../../../src/storage/cursor.js";
import { HostServer } from "../../../src/host/server.js";
import { ObservationEndpoint } from "../../../src/host/observation.js";
import { ControlService } from "../../../src/run/control.js";
import { RunObservationReader } from "../../../src/host/run-observation-reader.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-observe-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  origin: string;
  store: ExecutionStore;
  endpoint: ObservationEndpoint;
  server: HostServer;
  close(): Promise<void>;
}

async function harness(options: {
  snapshotDenied?: boolean;
  child?: boolean;
  heartbeatMs?: number;
  maxBacklogBytes?: number;
  maxFrameBytes?: number;
} = {}): Promise<Harness> {
  const dir = await root();
  const store = await ExecutionStore.open(dir);
  store.recordExecution({
    id: "execution-1",
    rootRunId: "execution-1",
    role: "main",
    activeGeneration: "1",
    state: "running",
    revision: 1,
  });
  if (options.child === true) {
    store.recordExecution({
      id: "child-1", rootRunId: "execution-1", parentId: "execution-1", role: "child",
      activeGeneration: "1", state: "running", revision: 1,
    });
  }

  const control = new ControlService({ readInput: () => "input" });
  const server = new HostServer({ port: 0, control });
  const published = await server.listen();
  const cursors = await CursorCodec.open(join(dir, "runtime"));
  const reader = new RunObservationReader({
    store, authorizeExecution: (principal) => principal === "user-1" && !options.snapshotDenied,
    authorizeRecord: () => true, activeEntryIdsOf: () => undefined,
  });
  const endpoint = new ObservationEndpoint({
    server: server.server!,
    store,
    cursors,
    origin: published.origin,
    limits: {
      heartbeatMs: options.heartbeatMs ?? 15_000,
      maxFrameBytes: options.maxFrameBytes ?? 1_048_576,
      maxBacklogBytes: options.maxBacklogBytes ?? 8_388_608,
    },
    authenticate: (token) => (token === "good-token" ? "user-1" : undefined),
    authorize: (principalId, runId) => principalId === "user-1"
      && (runId === "execution-1" || (options.child === true && runId === "child-1")),
    authorizationRevisionOf: () => "1",
    readSnapshot: (principal, runId) => reader.snapshot(principal, runId),
    readEvents: (principal, runId, afterSequence, throughSequence) =>
      reader.events(principal, runId, afterSequence, throughSequence),
    // The run an execution belongs to, read from the row rather than assumed:
    // a child belongs to its root, and an attachment to the child has to be
    // matched against events published under that root.
    rootRunOf: (runId) => store.readExecution(runId)?.rootRunId ?? runId,
  });

  return {
    origin: published.origin,
    store,
    endpoint,
    server,
    async close() {
      await endpoint.close();
      await server.close();
      await store.close();
    },
  };
}

function connect(origin: string, options: { autoPong?: boolean } = {}): Promise<WebSocket> {
  const url = new URL("/api/observe", origin);
  url.protocol = "ws:";
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options.autoPong === undefined
      ? { origin }
      : { origin, autoPong: options.autoPong });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/**
 * Collects frames into a queue.
 *
 * A `once` listener drops a frame that arrives before the next call, which makes
 * a two-frame sequence flaky; the queue keeps arrival order instead.
 */
function frameQueue(ws: WebSocket): () => Promise<Record<string, unknown>> {
  const queue: Record<string, unknown>[] = [];
  const waiting: ((frame: Record<string, unknown>) => void)[] = [];
  ws.on("message", (raw) => {
    const frame = JSON.parse(String(raw)) as Record<string, unknown>;
    const resolve = waiting.shift();
    if (resolve === undefined) queue.push(frame);
    else resolve(frame);
  });
  return () => {
    const frame = queue.shift();
    if (frame !== undefined) return Promise.resolve(frame);
    return new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve));
  };
}

/**
 * Waits until the host has handled every frame sent before this call.
 *
 * The socket delivers frames in order, so the answer to an unknown frame proves
 * the frames before it were already handled. Nothing is added to the protocol
 * for this: an unknown frame is answered the same way whether a check or a
 * stale client sent it.
 */
async function flush(
  nextFrame: () => Promise<Record<string, unknown>>,
  ws: WebSocket,
): Promise<Record<string, unknown>[]> {
  ws.send(JSON.stringify({ type: "flush_probe" }));
  const answered: Record<string, unknown>[] = [];
  for (;;) {
    const frame = await nextFrame();
    if (frame["code"] === "unknown_frame") return answered;
    answered.push(frame);
  }
}

describe("ObservationEndpoint", () => {
  it.each(["denied", "corrupt"])("refuses the attachment when its reader is %s", async (failure) => {
    const h = await harness({ snapshotDenied: failure === "denied" });
    try {
      if (failure === "corrupt") h.store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main", activeGeneration: "1", state: "invalid", revision: 1,
      });
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", runId: "execution-1" }));

      expect(await nextFrame()).toEqual({
        type: "error", code: "observation_unavailable", message: "The run observation is unavailable.",
      });
      ws.close();
    } finally {
      await h.close();
    }
  }, 5_000);

  it("carries actual authorized child facts through WebSocket and the normal client projection", async () => {
    const h = await harness();
    try {
      h.store.recordExecution({
        id: "child-1", rootRunId: "execution-1", parentId: "execution-1", role: "child",
        activeGeneration: "1", state: "waiting", revision: 3,
      });
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", runId: "execution-1" }));
      const snapshot = await nextFrame();
      const projection = new InMemoryProjectionStore();
      projection.apply(snapshot as ServerFrame);

      // The parent is listed before its child, and each row carries the label
      // and depth a reader needs to tell them apart.
      expect(deriveViewModel(projection.state(), viewInputs()).executions).toEqual([
        { id: "execution-1", role: "main", state: "running", selected: true, label: "main", depth: 0 },
        {
          id: "child-1", role: "child", state: "waiting", selected: false,
          label: "child 1", depth: 1, parentId: "execution-1",
        },
      ]);
      ws.close();
    } finally {
      await h.close();
    }
  }, 5_000);

  it("rejects an upgrade whose Origin does not match", async () => {
    const h = await harness();
    const url = new URL("/api/observe", h.origin);
    url.protocol = "ws:";

    const failed = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(url, { origin: "http://evil.example" });
      ws.once("open", () => resolve(false));
      ws.once("error", () => resolve(true));
    });

    expect(failed).toBe(true);
    await h.close();
  });

  it("closes the connection when authentication fails", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);

    ws.send(JSON.stringify({ type: "authenticate", token: "bad-token" }));

    const closed = await new Promise<boolean>((resolve) => {
      ws.once("close", () => resolve(true));
      setTimeout(() => resolve(false), 2_000);
    });

    expect(closed).toBe(true);
    await h.close();
  });

  it("accepts no run ID before authentication succeeds", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);

    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    const frame = await nextFrame();

    expect(frame["code"]).toBe("unauthenticated");
    ws.close();
    await h.close();
  });

  it("sends an authorized snapshot then caught_up", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);

    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    expect((await nextFrame())["type"]).toBe("authenticated");

    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    const snapshot = await nextFrame();
    const caughtUp = await nextFrame();

    expect(snapshot["type"]).toBe("snapshot");
    expect((snapshot["state"] as { executions: unknown[] }).executions).toHaveLength(1);
    expect(caughtUp["type"]).toBe("caught_up");
    ws.close();
    await h.close();
  });

  it("returns reset_required for a tampered cursor", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();

    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1", cursor: "tampered" }));

    expect((await nextFrame())["type"]).toBe("reset_required");
    ws.close();
    await h.close();
  });

  it("refuses a run the principal may not observe", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();

    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-other" }));

    expect((await nextFrame())["code"]).toBe("forbidden");
    ws.close();
    await h.close();
  });

  it("delivers a published event to an attached observer", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();
    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    await nextFrame();
    await nextFrame();

    h.endpoint.publish("execution-1", {
      sequence: 2,
      event: {
        kind: "execution", executionId: "execution-1", revision: 2,
        execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
      },
    });
    const event = await nextFrame();

    expect(event["type"]).toBe("event");
    ws.close();
    await h.close();
  });

  it("delivers a run's event to a connection attached to one of its children", async () => {
    // Events are published under the run, so a connection attached to a child
    // has to be matched against that run. Keying it by the child would deliver
    // the snapshot and then nothing, which is invisible until someone attaches
    // to a child rather than to the root.
    const h = await harness({ child: true });
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();
    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "child-1" }));
    await nextFrame();
    await nextFrame();

    h.endpoint.publish("execution-1", {
      sequence: 2,
      event: {
        kind: "execution", executionId: "child-1", revision: 2,
        execution: {
          id: "child-1", role: "child", parentId: "execution-1", generation: "1", state: "running", revision: 2,
        },
      },
    });
    const event = await nextFrame();

    expect(event["type"]).toBe("event");
    // The frame names the run, which is what the snapshot named: the attachment
    // was normalized to the run before anything was stored, so the client's
    // projection keys on the same value the event carries.
    expect(event["runId"]).toBe("execution-1");
    ws.close();
    await h.close();
  });

  it("refuses selection outside the attached run without changing the subscription", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();
    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    await nextFrame();
    await nextFrame();

    ws.send(JSON.stringify({
      type: "select", runId: "execution-1", executionId: "execution-other", presentationInterest: true,
    }));
    // The refused selection is answered before the probe, so everything that
    // arrives first is what the check is about.
    const answered = await flush(nextFrame, ws);
    expect(answered).toHaveLength(1);
    expect(answered[0]).toMatchObject({ type: "error", code: "forbidden" });

    h.endpoint.publish("execution-1", {
      sequence: 2,
      event: {
        kind: "execution", executionId: "execution-1", revision: 2,
        execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
      },
    });
    expect(await nextFrame()).toMatchObject({ type: "event", runId: "execution-1" });
    ws.close();
    await h.close();
  });

  it("replays events after a valid cursor without replacing the projection", async () => {
    const h = await harness();
    const first = await connect(h.origin);
    const firstFrame = frameQueue(first);
    first.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await firstFrame();
    first.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    const snapshot = await firstFrame();
    const caughtUp = await firstFrame();
    const cursor = caughtUp["cursor"];
    expect(typeof cursor).toBe("string");

    const projection = new InMemoryProjectionStore();
    projection.apply(snapshot as ServerFrame);
    await new Promise<void>((resolve) => {
      first.once("close", () => resolve());
      first.close();
    });

    h.store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "waiting", revision: 2,
    });
    h.store.appendEvent({
      rootRunId: "execution-1", executionId: "execution-1", generation: "1", kind: "execution",
      sourceKey: "execution-1:waiting", policyRef: "policy-1", recordedAt: "2026-01-02T09:00:00.000Z",
    });

    const second = await connect(h.origin);
    const secondFrame = frameQueue(second);
    second.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await secondFrame();
    second.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1", cursor }));

    const replayed = await secondFrame();
    expect(replayed).toMatchObject({ type: "event", runId: "execution-1" });
    expect(replayed["cursor"]).toEqual(expect.any(String));
    expect((await secondFrame())["type"]).toBe("caught_up");
    projection.apply(replayed as ServerFrame);
    expect(projection.state().executions.get("execution-1")?.state).toBe("waiting");

    second.close();
    await h.close();
  });

  it("closes a socket that does not authenticate within the heartbeat window", async () => {
    const h = await harness({ heartbeatMs: 60 });
    try {
      const ws = await connect(h.origin);
      // The socket is opened and left unauthenticated: the host closes it rather
      // than holding a connection that may never identify itself. The bound below
      // only fails the check early; the decision belongs to the host's timer.
      const closed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        ws.once("close", () => {
          clearTimeout(timer);
          resolve(true);
        });
      });

      expect(closed).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("rejects a frame above the configured ceiling", async () => {
    const h = await harness({ maxFrameBytes: 128 });
    try {
      const ws = await connect(h.origin);
      const closed = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        ws.once("close", () => {
          clearTimeout(timer);
          resolve(true);
        });
      });

      ws.send(JSON.stringify({ type: "authenticate", token: "good-token", padding: "x".repeat(512) }));

      expect(await closed).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("closes a live connection that stops answering the heartbeat", async () => {
    const h = await harness({ heartbeatMs: 50 });
    try {
      // A client that opens and identifies itself but never answers a ping is
      // the substitute for a dead link; the automatic pong is the one behaviour
      // replaced, and the host's decision is what this check observes.
      const ws = await connect(h.origin, { autoPong: false });
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();

      const closed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        ws.once("close", () => {
          clearTimeout(timer);
          resolve(true);
        });
      });

      expect(closed).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("reports who is observing an execution, and stops when the connection closes", async () => {
    const h = await harness({ child: true });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await nextFrame();
      await nextFrame();

      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual([]);

      ws.send(JSON.stringify({
        type: "select", runId: "execution-1", executionId: "child-1", presentationInterest: true,
      }));
      // The selection itself produces no frame: it is the fact presentation
      // reads, not something the subscribing client is told about.
      await flush(nextFrame, ws);
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual(["user-1"]);

      ws.send(JSON.stringify({
        type: "select", runId: "execution-1", executionId: "child-1", presentationInterest: false,
      }));
      await flush(nextFrame, ws);
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual([]);

      ws.send(JSON.stringify({
        type: "select", runId: "execution-1", executionId: "child-1", presentationInterest: true,
      }));
      await flush(nextFrame, ws);
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual(["user-1"]);

      // Detaching ends the subscription, so the reader is no longer a recipient:
      // a presentation generated for it would be generated for nobody.
      ws.send(JSON.stringify({ type: "detach", runId: "execution-1" }));
      await flush(nextFrame, ws);
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("does not deliver an event to a connection that has not attached", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const nextFrame = frameQueue(ws);
    ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
    await nextFrame();

    h.endpoint.publish("execution-1", {
      sequence: 2,
      event: {
        kind: "execution", executionId: "execution-1", revision: 2,
        execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
      },
    });

    // The next frame the client sees is its own attach reply, not the event.
    ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
    const first = await nextFrame();

    expect(first["type"]).toBe("snapshot");
    ws.close();
    await h.close();
  });
})
