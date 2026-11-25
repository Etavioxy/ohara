import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { CursorCodec } from "../../../src/storage/cursor.js";
import { HostServer } from "../../../src/host/server.js";
import { ObservationEndpoint, type SequencedWorkspaceEvent } from "../../../src/host/observation.js";
import { publishStoredEvents } from "../../../src/host/observation-events.js";
import { ControlService } from "../../../src/run/control.js";
import { RunObservationReader } from "../../../src/host/run-observation-reader.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

const roots: string[] = [];
/** Every host this file started, so a failed expectation cannot leave a socket open. */
const servers: HostServer[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-observe-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Closing before deleting the root: a host still holding the directory would make the removal race it.
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  origin: string;
  store: ExecutionStore;
  cursors: CursorCodec;
  endpoint: ObservationEndpoint;
  server: HostServer;
  close(): Promise<void>;
}

async function harness(options: {
  snapshotDenied?: boolean;
  /** Refuses only the first snapshot read, so a later attachment can succeed. */
  denyFirstSnapshotOnly?: boolean;
  child?: boolean;
  /** Records a second root run, so a connection can move between runs. */
  siblingRun?: boolean;
  heartbeatMs?: number;
  maxBacklogBytes?: number;
  maxFrameBytes?: number;
  /** Runs while the host reads replay history, which is the attach window. */
  whileReplaying?: (publish: (runId: string, sequenced: SequencedWorkspaceEvent) => void) => void;
  /** Runs while the host reads the snapshot, which is the other attach window. */
  whileReadingSnapshot?: (publish: (runId: string, sequenced: SequencedWorkspaceEvent) => void) => void;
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
  if (options.siblingRun === true) {
    store.recordExecution({
      id: "execution-2", rootRunId: "execution-2", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
  }

  const control = new ControlService({ readInput: () => "input" });
  const server = new HostServer({ port: 0, control });
  servers.push(server);
  const published = await server.listen();
  const cursors = await CursorCodec.open(join(dir, "runtime"));
  let snapshotsRefused = 0;
  // Built here rather than by `buildHostObservationReader`, and the difference is
  // the point of these checks: the host's builder fixes execution authorization to
  // existence, while the cases below are about a reader that denies one. Using the
  // shared builder would delete the denials instead of testing them. What it must
  // not drift on is the rest of the wiring, which is why every other harness in
  // this directory goes through the builder and this one names why it cannot.
  const reader = new RunObservationReader({
    store,
    authorizeExecution: (principal) => principal === "user-1"
      && !options.snapshotDenied
      && !(options.denyFirstSnapshotOnly === true && snapshotsRefused++ === 0),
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
      && (runId === "execution-1"
        || (options.child === true && runId === "child-1")
        || (options.siblingRun === true && runId === "execution-2")),
    authorizationRevisionOf: () => "1",
    readSnapshot: (principal, runId) => {
      options.whileReadingSnapshot?.((publishedRunId, sequenced) => {
        endpoint.publish(publishedRunId, sequenced);
      });
      return reader.snapshot(principal, runId);
    },
    readEvents: (principal, runId, afterSequence, throughSequence) => {
      // Publishing here lands inside the attach window: the connection holds its
      // buffer but is not attached yet, which is exactly the race the contract
      // describes between the high-water read and the replay.
      options.whileReplaying?.((publishedRunId, sequenced) => {
        endpoint.publish(publishedRunId, sequenced);
      });
      return reader.events(principal, runId, afterSequence, throughSequence);
    },
    // The run an execution belongs to, read from the row rather than assumed:
    // a child belongs to its root, and an attachment to the child has to be
    // matched against events published under that root.
    rootRunOf: (runId) => store.readExecution(runId)?.rootRunId ?? runId,
  });

  // The host publishes every appended event through the same wiring the
  // composition roots use; a harness that stated its own would make a live frame
  // a thing the check wrote rather than a thing the host produced.
  publishStoredEvents(store, endpoint);

  return {
    origin: published.origin,
    store,
    cursors,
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


/** The close the host chose: its code is what distinguishes one rule from another. */
function closureOf(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
  });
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

      // The parent is listed before its child, and each row carries the label,
      // depth and state carriers a reader needs to tell them apart.
      expect(deriveViewModel(projection.state(), viewInputs()).executions).toEqual([
        {
          id: "execution-1", role: "main", state: "running", selected: true, label: "main", depth: 0,
          stateToken: "var(--color-exec-running)", stateLabel: "running", stateShape: "▶",
        },
        {
          id: "child-1", role: "child", state: "waiting", selected: false,
          label: "child 1", depth: 1, parentId: "execution-1",
          stateToken: "var(--color-exec-waiting)", stateLabel: "waiting", stateShape: "⏸",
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

    const outcome = await new Promise<string>((resolve) => {
      const ws = new WebSocket(url, { origin: "http://evil.example" });
      ws.once("open", () => resolve("upgraded"));
      ws.once("error", (error) => resolve(error.message));
    });

    // The upgrade is refused rather than accepted, and the socket never reports
    // an open connection it could then be attached to.
    expect(outcome).toContain("403");
    await h.close();
  });

  it("closes the connection when authentication fails", async () => {
    const h = await harness();
    const ws = await connect(h.origin);
    const frames: Record<string, unknown>[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Record<string, unknown>));

    ws.send(JSON.stringify({ type: "authenticate", token: "bad-token" }));

    // A rejected token ends the connection and never reports a principal, so the
    // only frame this socket can receive is the close itself.
    expect((await closureOf(ws)).code).toBe(1005);
    expect(frames.filter((frame) => frame["type"] === "authenticated")).toHaveLength(0);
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
      type: "select", requestId: "select-1", runId: "execution-1",
      executionId: "execution-other", presentationInterest: true,
    }));
    // The refused selection is answered before the probe, so everything that
    // arrives first is what the check is about.
    const answered = await flush(nextFrame, ws);
    expect(answered).toHaveLength(1);
    expect(answered[0]).toMatchObject({ type: "error", requestId: "select-1", code: "forbidden" });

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

  it("replays a run's presentations to a reader catching up from a cursor", async () => {
    // A presentation is a record the run produced, so catching up from a cursor
    // hands the reader the same records the live stream would have: a reader
    // that reconnects must not silently lose what was published while it was
    // away. Withholding until it states a selection would lose them for good,
    // because the cursor advances past what the host already delivered.
    const h = await harness({ child: true });
    try {
      const first = await connect(h.origin);
      const firstFrame = frameQueue(first);
      first.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await firstFrame();
      first.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await firstFrame();
      const cursor = (await firstFrame())["cursor"] as string;
      first.close();

      for (const [index, executionId] of ["child-1", "execution-1"].entries()) {
        h.store.appendEvent({
          rootRunId: "execution-1", executionId, generation: "1", kind: "presentation",
          payloadRef: `ohara://report/report-${index + 1}?revision=1`,
          sourceKey: `presentation-${index}`, policyRef: "policy-1",
          recordedAt: "2026-01-02T09:00:00.000Z",
        });
      }

      const second = await connect(h.origin);
      const secondFrame = frameQueue(second);
      second.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await secondFrame();
      second.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1", cursor }));

      const replayed: Record<string, unknown>[] = [];
      for (;;) {
        const frame = await secondFrame();
        if (frame["type"] === "caught_up") break;
        replayed.push(frame);
      }

      expect(replayed.filter((frame) => frame["type"] === "event")).toHaveLength(2);
      second.close();
    } finally {
      await h.close();
    }
  });

  it("delivers the same event fact live and when replayed from a cursor", async () => {
    // One event must read the same either way: a client that reconnects and
    // catches up from its cursor must land on the frame it would have received
    // had it stayed attached.
    const h = await harness();
    try {
      const live = await connect(h.origin);
      const liveFrame = frameQueue(live);
      live.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await liveFrame();
      live.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await liveFrame();
      await liveFrame();

      h.store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "waiting", revision: 2,
      });
      const appended = h.store.appendEvent({
        rootRunId: "execution-1", executionId: "execution-1", generation: "1",
        kind: "execution", sourceKey: "execution-1:waiting", policyRef: "policy-1",
        recordedAt: "2026-01-02T09:00:00.000Z",
      });
      const liveEvent = (await liveFrame())["event"];

      const replaying = await connect(h.origin);
      const replayFrame = frameQueue(replaying);
      replaying.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await replayFrame();
      const cursor = h.cursors.encode({
        principalId: "user-1", rootRunId: "execution-1",
        authorizationRevision: "1", sequence: appended.seq - 1,
      });
      replaying.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1", cursor }));

      expect((await replayFrame())["event"]).toEqual(liveEvent);

      replaying.close();
      live.close();
    } finally {
      await h.close();
    }
  });

  it("replays only the generation the snapshot enumerates", async () => {
    // A relaunch retires the generation that recorded an event while the
    // execution keeps its identity. The snapshot reads one generation, so a
    // replay that read every generation would hand a catching-up client rows
    // the snapshot deliberately left out, and the two would disagree about the
    // same execution.
    const h = await harness();
    try {
      const first = await connect(h.origin);
      const firstFrame = frameQueue(first);
      first.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await firstFrame();
      first.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await firstFrame();
      const cursor = (await firstFrame())["cursor"] as string;
      first.close();

      // Recorded under generation "1", which the execution then left.
      h.store.appendEvent({
        rootRunId: "execution-1", executionId: "execution-1", generation: "1",
        kind: "presentation", payloadRef: "ohara://report/retired?revision=1",
        sourceKey: "presentation-retired", policyRef: "policy-1",
        recordedAt: "2026-01-02T09:00:00.000Z",
      });
      h.store.recordGeneration({
        executionId: "execution-1", generation: "2", sessionId: "session-2",
        scopeRef: "scope-1", configurationRef: "configuration-1", readPolicies: [], state: "running",
      });
      h.store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "2", state: "running", revision: 2,
      });

      const second = await connect(h.origin);
      const secondFrame = frameQueue(second);
      second.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await secondFrame();
      second.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1", cursor }));

      const replayed: Record<string, unknown>[] = [];
      for (;;) {
        const frame = await secondFrame();
        if (frame["type"] === "caught_up") break;
        replayed.push(frame);
      }

      // The retired generation's record is not replayed, because the snapshot
      // this connection could have asked for instead would not have named it.
      expect(replayed.filter((frame) => frame["type"] === "event")).toEqual([]);
      second.close();
    } finally {
      await h.close();
    }
  });

  it("closes a socket that does not authenticate before its window elapses", async () => {
    // The deadline is advanced rather than waited for: what is asserted is the
    // host's decision at the window, not how fast this machine reaches it.
    const h = await harness({ heartbeatMs: 60 });
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
      const ws = await connect(h.origin);
      const frames: Record<string, unknown>[] = [];
      ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Record<string, unknown>));
      const closed = closureOf(ws);

      // Nothing is sent. The host closes the socket on its own window rather than
      // holding a connection that may never identify itself.
      await vi.advanceTimersByTimeAsync(60);

      const close = await closed;
      vi.useRealTimers();

      expect(close.code).toBe(1005);
      expect(frames.filter((frame) => frame["type"] === "authenticated")).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  it("rejects a frame above the configured ceiling", async () => {
    const h = await harness({ maxFrameBytes: 128 });
    try {
      const ws = await connect(h.origin);
      const frames: Record<string, unknown>[] = [];
      ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Record<string, unknown>));
      const closed = closureOf(ws);

      ws.send(JSON.stringify({ type: "authenticate", token: "good-token", padding: "x".repeat(512) }));

      // 1009 is the transport's own "message too big", which is the rule that
      // fired; a socket closed for another reason would report a different code.
      const close = await closed;

      expect(close.code).toBe(1009);
      // The oversized frame never reaches the application: it is refused before
      // its payload is read, so no frame of any kind is answered.
      expect(frames.filter((frame) => frame["type"] !== "connection")).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  // The bound is stated rather than inherited: a host that kept the link must
  // fail the check in seconds, not sit until the runner's default timeout.
  it("closes a live connection that stops answering the heartbeat", { timeout: 2_000 }, async () => {
    const h = await harness({ heartbeatMs: 50 });
    try {
      // A client that opens and identifies itself but never answers a ping is
      // the substitute for a dead link; the automatic pong is the one behaviour
      // replaced, and the host's decision is what this check observes.
      // The clock is installed before the connection exists, because the host
      // schedules its heartbeat when the socket is opened: a virtual clock
      // installed afterwards cannot reach a timer the real one already holds.
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
      const ws = await connect(h.origin, { autoPong: false });
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      const closed = closureOf(ws);

      // The host closes on the second window: the first ping is sent and the
      // next one finds it unanswered. 1006 is an abnormal closure, which is what
      // a terminated transport reports: the host stopped waiting and dropped the
      // link rather than closing it politely.
      //
      // Two windows are advanced and no more. This client never answers, so no
      // round trip is being waited for: the second window is the whole check, and
      // advancing past it would hide a host that acted later than it promised.
      await vi.advanceTimersByTimeAsync(2 * 50);
      expect((await closed).code).toBe(1006);
      vi.useRealTimers();
    } finally {
      await h.close();
    }
  });

  it("delivers a run's presentation to every reader of the run", async () => {
    // A presentation is a record the run produced, so it travels to the run's
    // readers the way every other record does. Addressing it by the execution
    // that produced it instead would make one event kind reach a different set
    // of connections than the rest, and the snapshot — which names the run's
    // presentations — would disagree with what the stream delivers.
    const h = await harness({ child: true });
    try {
      const first = await connect(h.origin);
      const firstFrame = frameQueue(first);
      first.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await firstFrame();
      first.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await firstFrame();
      await firstFrame();

      const second = await connect(h.origin);
      const secondFrame = frameQueue(second);
      second.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await secondFrame();
      second.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1" }));
      await secondFrame();
      await secondFrame();

      h.endpoint.publish("execution-1", {
        sequence: 3,
        event: {
          kind: "presentation", executionId: "child-1", revision: 3,
          recordRef: "ohara://report/report-1?revision=1",
        },
      });

      expect(await flush(firstFrame, first)).toHaveLength(1);
      expect(await flush(secondFrame, second)).toHaveLength(1);

      first.close();
      second.close();
    } finally {
      await h.close();
    }
  });

  it("identifies each observing reader separately even under one principal", async () => {
    // A recipient is a session, not a principal. Two readers of the same
    // principal are two recipients observing independently, so the identity a
    // presentation is requested for names one connection: a principal-level
    // answer would have to merge the two, and merging would have to choose which
    // of them a payload is for.
    const h = await harness({ child: true });
    try {
      const first = await connect(h.origin);
      const firstFrame = frameQueue(first);
      first.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await firstFrame();
      first.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await firstFrame();
      await firstFrame();
      first.send(JSON.stringify({
        type: "select", requestId: "s1", runId: "execution-1", executionId: "child-1", presentationInterest: true,
      }));
      await flush(firstFrame, first);

      const second = await connect(h.origin);
      const secondFrame = frameQueue(second);
      second.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await secondFrame();
      second.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1" }));
      await secondFrame();
      await secondFrame();
      second.send(JSON.stringify({
        type: "select", requestId: "s2", runId: "execution-1", executionId: "execution-1", presentationInterest: true,
      }));
      await flush(secondFrame, second);

      // The two readers are on different executions, so each execution has one
      // recipient and the identities differ.
      const childRecipients = h.endpoint.observingRecipientsOf("child-1");
      const mainRecipients = h.endpoint.observingRecipientsOf("execution-1");
      expect(childRecipients).toHaveLength(1);
      expect(mainRecipients).toHaveLength(1);
      expect(childRecipients[0]).not.toBe(mainRecipients[0]);
      // Neither identity is the principal both connections authenticated as:
      // the principal names who the reader is, the recipient names which reader.
      expect(childRecipients[0]).not.toBe("user-1");
      expect(mainRecipients[0]).not.toBe("user-1");

      // A reader that withdrew its interest is no longer a recipient, while the
      // reader that kept it is: the identity names the connection, so ending one
      // reader's interest does not end the other's.
      first.send(JSON.stringify({
        type: "select", requestId: "s3", runId: "execution-1", executionId: "child-1", presentationInterest: false,
      }));
      await flush(firstFrame, first);
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual([]);

      // One reader leaving does not withdraw the other, because the identity
      // that ended was the connection's rather than the principal's. The detach
      // is flushed before the question is asked, so the answer is not read
      // against a frame the host has yet to handle.
      first.send(JSON.stringify({ type: "detach", runId: "execution-1" }));
      await flush(firstFrame, first);
      expect(h.endpoint.observingRecipientsOf("execution-1")).toEqual(mainRecipients);

      second.close();
    } finally {
      await h.close();
    }
  });

  it("forgets the selection when the connection moves to another run", async () => {
    // A selection names an execution inside one run. Attaching to a different
    // run leaves that name behind: it is a reading position inside a run the
    // reader left, so the host must not keep answering for it. The recipient
    // query is what shows the difference; a refusal of a later `select` would
    // not, because that request is refused for naming an execution outside the
    // run it attaches to whether or not the old selection was kept.
    const h = await harness({ child: true, siblingRun: true });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await nextFrame();
      await nextFrame();
      ws.send(JSON.stringify({
        type: "select", requestId: "s1", runId: "execution-1", executionId: "child-1", presentationInterest: true,
      }));
      await flush(nextFrame, ws);
      expect(h.endpoint.observingRecipientsOf("child-1")).toHaveLength(1);

      ws.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-2" }));
      await nextFrame();
      await nextFrame();

      // The move cleared the selection, so the reader is no longer a recipient
      // for an execution of the run it left.
      expect(h.endpoint.observingRecipientsOf("child-1")).toEqual([]);
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("ignores a detach that names a run the connection is not observing", async () => {
    // One connection holds one subscription. A view closing a run this socket is
    // not attached to must not end the subscription it does hold: that would
    // detach a sibling view from a run nobody asked to leave.
    const h = await harness({ child: true });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await nextFrame();
      await nextFrame();

      ws.send(JSON.stringify({ type: "detach", runId: "execution-other" }));
      await flush(nextFrame, ws);

      // Still subscribed to the run it attached to.
      h.endpoint.publish("execution-1", {
        sequence: 2,
        event: {
          kind: "execution", executionId: "execution-1", revision: 2,
          execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
        },
      });
      expect((await nextFrame())["type"]).toBe("event");
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("stops delivering to a reader once it detaches", async () => {
    // Detaching ends the subscription, so nothing reaches a reader that went
    // away. The frame is what proves it: the connection stays open, so a socket
    // that merely stopped being listed would look the same as a closed one.
    const h = await harness({ child: true });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      await nextFrame();
      await nextFrame();

      ws.send(JSON.stringify({ type: "detach", runId: "execution-1" }));
      await flush(nextFrame, ws);
      h.endpoint.publish("execution-1", {
        sequence: 2,
        event: {
          kind: "execution", executionId: "execution-1", revision: 2,
          execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
        },
      });

      expect(await flush(nextFrame, ws)).toEqual([]);
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("ends the subscription when the detach names the execution that attached", async () => {
    // An attachment may name any execution in the run, and the host normalizes
    // it to the run. A detach naming that same execution therefore names the
    // subscription it created, and must end it: comparing the two as raw strings
    // would accept an attach to a child and then silently ignore its detach.
    const h = await harness({ child: true });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "child-1" }));
      await nextFrame();
      await nextFrame();

      ws.send(JSON.stringify({ type: "detach", runId: "child-1" }));
      await flush(nextFrame, ws);
      h.endpoint.publish("execution-1", {
        sequence: 2,
        event: {
          kind: "execution", executionId: "execution-1", revision: 2,
          execution: { id: "execution-1", role: "main", generation: "1", state: "running", revision: 2 },
        },
      });

      expect(await flush(nextFrame, ws)).toEqual([]);
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("does not charge a later attachment for bytes a previous one left behind", async () => {
    // The buffer and its byte count describe one attachment on one connection. A
    // refused attach that had already buffered events must release both, or the
    // next attach on the same socket starts part-way to the ceiling and a healthy
    // viewer is closed by a limit it never crossed.
    const event = (revision: number) => ({
      kind: "execution" as const, executionId: "execution-1", revision,
      execution: { id: "execution-1", role: "main" as const, generation: "1", state: "running", revision },
    });
    let attaches = 0;
    const h = await harness({
      denyFirstSnapshotOnly: true,
      // One event fits; two do not, so only a carried-over count can trip it.
      // The ceiling is a round number rather than the test recomputing the byte
      // count the host charges: measuring the frame here would let the check
      // agree with the code by sharing its mistake.
      maxBacklogBytes: 700,
      whileReadingSnapshot: (publish) => {
        attaches += 1;
        publish("execution-1", { sequence: attaches, event: event(attaches) });
      },
    });
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));
      await nextFrame();

      // First attachment is refused after buffering one event.
      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      expect(await nextFrame()).toMatchObject({ code: "observation_unavailable" });

      // The second attachment on the same socket is healthy and must survive.
      // The race is the assertion: either the host answers with a snapshot, or it
      // closed a viewer that crossed no ceiling. Both are decided by the host, so
      // no timer is involved in which one wins.
      const closed = new Promise<"closed">((resolve) => ws.once("close", () => resolve("closed")));
      ws.send(JSON.stringify({ type: "attach", requestId: "r2", runId: "execution-1" }));
      const first = await Promise.race([nextFrame(), closed]);
      expect(first).not.toBe("closed");
      expect((first as Record<string, unknown>)["type"]).toBe("snapshot");
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("authenticates a native client from the bearer on its upgrade request", async () => {
    // `docs/desktop-app.md` §Credentials on ordinary requests: "Every HTTP request and observation
    // connection between it and the host has Authorization attached by the shell", and
    // `docs/host-connection-protocol.md` §Pairing and session lifetime sends a non-browser client through
    // the published host-only credential rather than through a frame. The desktop renderer therefore has
    // no token to put in an `authenticate` frame — a host that only read the frame would leave every such
    // client connecting until the authentication window closed it, with nothing to show.
    const h = await harness();
    try {
      const url = new URL("/api/observe", h.origin);
      url.protocol = "ws:";
      const ws = new WebSocket(url, { origin: h.origin, headers: { authorization: "Bearer good-token" } });
      const nextFrame = frameQueue(ws);
      await new Promise((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });

      // The host states the identity it resolved, so the connection is usable without a frame the client
      // cannot fill in.
      const authenticated = await nextFrame();
      expect(authenticated["type"]).toBe("authenticated");
      expect(authenticated["principalId"]).toBe("user-1");

      ws.send(JSON.stringify({ type: "attach", requestId: "r1", runId: "execution-1" }));
      expect((await nextFrame())["type"]).toBe("snapshot");
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("still admits a connection with no bearer, which is the browser lane", async () => {
    // The header path must not become the only path: a browser obtains its session by exchanging a pairing
    // token and sends it in the `authenticate` frame, with no `Authorization` on the upgrade it can
    // construct. A host that required a header would refuse every browser session.
    const h = await harness();
    try {
      const ws = await connect(h.origin);
      const nextFrame = frameQueue(ws);
      ws.send(JSON.stringify({ type: "authenticate", token: "good-token" }));

      expect((await nextFrame())["type"]).toBe("authenticated");
      ws.close();
    } finally {
      await h.close();
    }
  });

  it("refuses the upgrade when the bearer it carries is not the host's", async () => {
    // A presented credential that cannot be honoured does not establish a connection: accepting it and
    // then refusing every frame would leave the client holding a connection the host agreed to, which is
    // the silence the origin check already refuses to produce.
    const h = await harness();
    try {
      const url = new URL("/api/observe", h.origin);
      url.protocol = "ws:";
      const outcome = await new Promise<string>((resolve) => {
        const ws = new WebSocket(url, { origin: h.origin, headers: { authorization: "Bearer bad-token" } });
        ws.once("open", () => resolve("upgraded"));
        ws.once("error", (error) => resolve(error.message));
      });

      expect(outcome).toContain("401");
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
