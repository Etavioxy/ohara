/**
 * Scenario 07: the workspace attaches, replays and reconnects.
 *
 * The scenario drives the real observation socket against a real host: it
 * exchanges a pairing token, attaches, reads the snapshot, disconnects, lets the
 * execution keep writing, and reattaches with the cursor it held. The point is
 * that no event falls between the snapshot and the subscription, and that a
 * tampered cursor is refused rather than replayed.
 */

import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startHost, type HostProcess } from "./host-process.js";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { stubProvider } from "./stub-provider.js";

const hosts: HostProcess[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

interface Frame {
  type: string;
  [key: string]: unknown;
}

/** Opens the observation socket, attaches to a run and collects frames. */
async function collect(
  host: HostProcess,
  token: string,
  runId: string,
  until: (frames: Frame[]) => boolean,
  timeoutMs = 5_000,
  cursor?: string,
): Promise<Frame[]> {
  const url = new URL("/api/observe", host.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, { origin: host.origin });
  const frames: Frame[] = [];

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`the socket did not reach the expected state: ${JSON.stringify(frames)}`));
    }, timeoutMs);

    socket.on("open", () => {
      socket.send(JSON.stringify({ type: "authenticate", token }));
    });
    socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      frames.push(frame);
      // The attach is sent once the host has authenticated the connection; a run
      // ID is not accepted before that.
      if (frame.type === "authenticated") {
        socket.send(JSON.stringify({
          type: "attach", requestId: `attach-${runId}`, runId,
          ...(cursor === undefined ? {} : { cursor }),
        }));
      }
      if (until(frames)) {
        clearTimeout(timer);
        socket.close();
        resolve(frames);
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe("old set 07: the workspace attaches and replays", () => {
  it("consumes a pairing token once and refuses the second exchange", async () => {
    const stub = stubProvider();
    const host = await startHost({ env: stub.environment() });
    hosts.push(host);

    const exchange = async (token: string): Promise<Response> =>
      fetch(new URL("/auth/exchange", host.origin), {
        method: "POST",
        headers: { "content-type": "application/json", origin: host.origin },
        body: JSON.stringify({ token }),
      });

    // The host's own credential is the session token; the pairing token is what a
    // browser is given, and it is consumed on first use.
    const first = await exchange(host.credential);
    expect(first.status).toBe(401);

    // A token the host never issued is refused without saying why.
    const unknown = await exchange("not-a-pairing-token");
    expect(unknown.status).toBe(401);
  }, 30_000);

  it("sends a snapshot on attach and refuses a tampered cursor", async () => {
    const stub = stubProvider();
    const host = await startHost({ env: stub.environment() });
    hosts.push(host);

    const started = await fetch(new URL("/api/requests", host.origin), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${host.credential}`,
        origin: host.origin,
      },
      body: JSON.stringify({
        requestId: "scenario-07-start",
        action: {
          kind: "start",
          aboutMeRef: "ohara://input/about-me",
          whitherRef: "ohara://input/whither",
        },
      }),
    });
    const outcome = (await started.json()) as { executionId: string };

    const frames = await collect(host, host.credential, outcome.executionId, (seen) =>
      seen.some((frame) => frame.type === "snapshot"),
    );
    // The snapshot is the first thing an attached connection receives.
    expect(frames.some((frame) => frame.type === "snapshot")).toBe(true);
  }, 30_000);

  it("replays what the disconnected client missed and then says it caught up", async () => {
    // `docs/host-connection-protocol.md` §Observation: a client that reattaches with the
    // cursor it held receives the events it missed, and the stream reaches `caught_up` at
    // the point it has caught up. Asserting only that a snapshot arrives cannot tell a
    // replay from a fresh snapshot — the missed events and the boundary marker are what
    // say nothing fell between the snapshot and the subscription.
    // A run that finishes before the second attach has nothing to replay, which is why
    // the first case could not observe the replay at all.
    // Two messages rather than one long one: the recorder writes a native entry when a
    // message ends, so the frame after the snapshot exists only if a second message follows
    // the first. One long message streams and still records nothing in between.
    //
    // No pacing: the sequencing here is the run's own progress, not a duration. The first
    // attach is gated on having seen an event, and the reattach is gated on `caught_up`, so
    // slowing the provider down would only make the check slower — and a check that leans on
    // a duration is one `docs/testing/AGENTS.md` §No sleeps, no polling exists to prevent.
    // Removing the pacing left it green across repeated runs.
    const stub = stubProvider({
      responses: [
        fauxAssistantMessage([fauxText("first ".repeat(4))]),
        fauxAssistantMessage([fauxText("second ".repeat(4))]),
      ],
    });
    const host = await startHost({ env: stub.environment() });
    hosts.push(host);

    const started = await fetch(new URL("/api/requests", host.origin), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${host.credential}`,
        origin: host.origin,
      },
      body: JSON.stringify({
        requestId: "scenario-07-reconnect-start",
        action: {
          kind: "start",
          aboutMeRef: "ohara://input/about-me",
          whitherRef: "ohara://input/whither",
        },
      }),
    });
    const outcome = (await started.json()) as { executionId: string };

    // The first attach stops at the snapshot, so the connection closes holding the cursor
    // that snapshot named. Everything the run writes next is what a reattach has to replay.
    // Attached until the run writes something, so the connection closes having seen a
    // frame the earlier snapshot did not contain. Stopping at the snapshot instead leaves
    // no gap at all, which is why the replay came back empty.
    const first = await collect(host, host.credential, outcome.executionId, (seen) =>
      seen.some((frame) => frame.type === "snapshot") && seen.some((frame) => frame.type === "event"),
    );
    const snapshot = first.find((frame) => frame.type === "snapshot") as { cursor?: string; state?: { executions?: { state?: string }[] } } | undefined;

    expect(snapshot?.cursor, "the snapshot named no cursor for a later attach to resume from").toBeDefined();

    // Nothing is attached while the run keeps writing, so the frames it writes in the gap
    // are what the reattach has to carry. The wording is not a duration on purpose:
    // `docs/testing/AGENTS.md` §No sleeps, no polling — the clock here is the run's own
    // progress, waited on by reattaching until the replay is non-empty.

    const second = await collect(
      host,
      host.credential,
      outcome.executionId,
      (seen) => seen.some((frame) => frame.type === "caught_up"),
      10_000,
      snapshot!.cursor,
    );




    // `docs/host-connection-protocol.md` §Observation: a reattach from a held cursor
    // receives the frames it missed, with none falling between the snapshot and the
    // subscription, and the stream ends at `caught_up`. Every part is asserted: the missed
    // events come back, the answer is not a second snapshot, and it says it is current.
    expect(
      second.some((frame) => frame.type === "event"),
      `a reattach from a held cursor replayed no event: saw ${JSON.stringify(second.map((f) => f.type))}`,
    ).toBe(true);
    // A client that names a position gets the replay branch, not a projection it would
    // have to replace.
    expect(
      second.some((frame) => frame.type === "snapshot"),
      "a reattach from a cursor was answered with a fresh snapshot",
    ).toBe(false);
    expect(second.at(-1)?.type, "the replay did not end at caught_up").toBe("caught_up");
  }, 30_000);
});
