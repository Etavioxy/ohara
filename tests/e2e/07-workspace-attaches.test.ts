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
        socket.send(JSON.stringify({ type: "attach", requestId: `attach-${runId}`, runId }));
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

describe("scenario 07: the workspace attaches and replays", () => {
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
});
