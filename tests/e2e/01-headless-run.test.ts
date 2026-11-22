/**
 * Scenario 01: a headless run reaches a terminal state.
 *
 * The scenario starts a real host, submits a start, and waits for the execution to settle on
 * the host's own observation of its state. The model provider is scripted; everything else is
 * real.
 *
 * It does not read the trajectory back. This build serves no endpoint that exposes an
 * execution's event sequence, so a title promising one would describe a check that does not
 * exist — and a reader would take the promise for the evidence.
 */

import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startHost, type HostProcess } from "./host-process.js";
import { stubProvider } from "./stub-provider.js";

const hosts: HostProcess[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

async function post(host: HostProcess, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, host.origin), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${host.credential}`, origin: host.origin },
    body: JSON.stringify(body),
  });
}

/**
 * Waits for an execution to reach a terminal state, gated on the host's own observation.
 *
 * Not a poll: `docs/testing/AGENTS.md` §No sleeps, no polling — a check that waits for a
 * duration fails on a slow machine and passes on a fast one for the wrong reason. The host
 * publishes an `execution` frame whenever a state changes, so the signal the run emits is what
 * this waits on. The snapshot is read too, because a run that settled before the connection
 * attached would otherwise look like one that never settles.
 */
async function waitForTerminal(host: HostProcess, executionId: string): Promise<{ state: string }> {
  const url = new URL("/api/observe", host.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, { origin: host.origin });
  const terminal = ["stopped", "completed", "failed", "interrupted"];
  let last = "unknown";

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`the run never settled; it was ${last}`));
    }, 30_000);
    const finish = (state: string): void => {
      clearTimeout(timer);
      socket.close();
      resolve({ state });
    };
    socket.on("open", () => socket.send(JSON.stringify({ type: "authenticate", token: host.credential })));
    socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as {
        type: string;
        state?: { executions?: { id: string; state?: string }[] };
        event?: { kind?: string; executionId?: string; execution?: { state?: string } };
      };
      if (frame.type === "authenticated") {
        socket.send(JSON.stringify({ type: "attach", requestId: `attach-${executionId}`, runId: executionId }));
        return;
      }
      const current = frame.type === "snapshot"
        ? frame.state?.executions?.find((row) => row.id === executionId)?.state
        : frame.event?.kind === "execution" && frame.event.executionId === executionId
          ? frame.event.execution?.state
          : undefined;
      if (current === undefined) return;
      last = current;
      if (terminal.includes(current)) finish(current);
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe("old set 01: a headless run reaches a terminal state", () => {
  it("publishes the port it bound and accepts a start", async () => {
    const stub = stubProvider();
    const host = await startHost({ env: stub.environment() });
    hosts.push(host);

    // The host publishes the port it actually bound, not the one it was asked for.
    expect(host.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const response = await post(host, "/api/requests", {
      requestId: "scenario-01-start",
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
        prompt: "plan the trip",
      },
    });

    expect(response.status).toBe(202);
    const outcome = (await response.json()) as { accepted: boolean; executionId?: string };
    expect(outcome.accepted).toBe(true);
    expect(outcome.executionId).toBeDefined();

    // Acceptance is not completion, and the title claims the run reaches a terminal state.
    // A host that accepted the request and then did nothing would satisfy every assertion
    // above — which is exactly what this check used to do.
    //
    // No assertion follows: `waitForTerminal` resolves only from a terminal state and names
    // what it saw when it gives up, so a separate membership check would restate the gate's own
    // condition and could never fail on its own.
    await waitForTerminal(host, outcome.executionId!);
  }, 60_000);
});
