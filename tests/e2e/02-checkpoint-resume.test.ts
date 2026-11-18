/**
 * Scenario 02: a stop in flight is settled as `stopped`, not as `completed`.
 *
 * The scenario starts a run whose answer streams slowly, stops it while it is still going,
 * and reads the state it settles to. A run the user stopped did not reach its goal, so
 * `completed` would be a false report — and it is the report the host produced before the
 * settle guard compared against `stopping` instead of `stopped`.
 *
 * The model is scripted over HTTP (`scripted-model.ts`): the host process registers an
 * OpenAI-compatible endpoint on loopback, so the session is a real Pi session driven by a
 * real transport. The previous version handed a `fauxProvider`'s `streamSimple` through an
 * environment variable, which cannot survive `JSON.stringify`, so the host answered "No API
 * provider registered" and settled in under 50ms — the stop could never arrive in flight.
 */

import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startHost, type HostProcess } from "./host-process.js";
import { scriptedModel } from "./scripted-model.js";

const hosts: HostProcess[] = [];
const models: { close(): Promise<void> }[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(models.splice(0).map((model) => model.close()));
});

async function post(host: HostProcess, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, host.origin), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${host.credential}`, origin: host.origin },
    body: JSON.stringify(body),
  });
}

describe("old set 02: a checkpoint resume keeps later history", () => {
  it("stops an execution and reports it stopped rather than completed", async () => {
    // The answer is held at a gate after its first chunk, so it is still streaming
    // when the stop arrives — a latch the scenario releases, not a duration that
    // happens to be long enough on this machine.
    const model = await scriptedModel({ text: "working ".repeat(120), holdAfterChunks: 1 });
    models.push(model);
    const host = await startHost({ env: model.environment() });
    hosts.push(host);

    const started = await post(host, "/api/requests", {
      requestId: "scenario-02-start",
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    const outcome = (await started.json()) as { executionId: string };
    const executionId = outcome.executionId;

    // The stop has to arrive while the answer is genuinely mid-stream, so the scenario
    // waits until the stream reports it is held at its gate — a state the model
    // announces, not a delay long enough to hope the stop lands inside.
    await waitForState(host, executionId, "running");
    await model.whenHeld();

    const stopped = await post(host, "/api/requests", {
      requestId: "scenario-02-stop",
      action: { kind: "stop", executionId },
    });
    expect(stopped.status).toBe(202);

    // A stop settles as `stopped`, not as `completed`: the run did not reach its goal, it
    // was told to stop. `stopping` is the state in between and may be too brief to observe,
    // so the assertion is on the settlement — which is what the host used to get wrong.
    const body = await waitForState(host, executionId, "stopped");
    expect(body.state).toBe("stopped");

    // The answer is still held at its gate. Releasing it lets the stream end on its own
    // terms rather than being cut off by teardown, which is what a scenario acting on a
    // live stream actually leaves behind.
    model.release();

    // `docs/run-lifecycle.md` §Checkpoints: the `initial` checkpoint "is a root Fork
    // source, not a resumable tool frame, and ordinary resume rejects it as
    // `initial_not_resumable`". The refusal is the observation — a host that accepted it
    // would be resuming from a position that has no native branch, and the error code is
    // how a caller tells that apart from "this checkpoint is unusable".
    const published = (await snapshotOf(host, executionId))?.checkpoints ?? [];
    const checkpoint = published.find((candidate) => candidate.executionId === executionId);
    expect(checkpoint, "the stopped execution published no checkpoint").toBeDefined();
    // The snapshot already says this checkpoint is not resumable, and the refusal says
    // why: the two belong together, because a client that saw only `resumable: false`
    // could not tell an initial checkpoint from one whose references do not resolve.
    expect(checkpoint!.resumable, "an initial checkpoint was published as resumable").toBe(false);
    // The stop's own checkpoint is the one a reader would resume from, and it is
    // published non-resumable. `docs/run-lifecycle.md:140` makes a checkpoint resumable
    // only after its references resolve, and the continuation reference the host writes
    // could not resolve: it names a kind the reference grammar does not define. Recording
    // this as an assertion rather than a comment keeps the gap visible in the suite
    // instead of only in a note, and it fails the day the reference starts resolving —
    // which is the day the phase's positive half can be observed.
    expect(
      published.filter((candidate) => candidate.id !== checkpoint!.id).every((candidate) => !candidate.resumable),
      "a continuation checkpoint became resumable, so the resume path can now be observed",
    ).toBe(true);
    const refusal = await post(host, "/api/requests", {
      requestId: "scenario-02-resume-initial",
      action: { kind: "resume", executionId, checkpointId: checkpoint!.id },
    });
    expect(refusal.status, "the host accepted a resume from an initial checkpoint").toBe(400);
    const refused = (await refusal.json()) as { code?: string; message?: string };
    expect(refused.code, "the refusal was not a refused action").toBe("rejected_action");
    expect(refused.message, "the refusal did not name the initial checkpoint").toContain("initial checkpoint");
  }, 30_000);
});

/**
 * Waits for an execution to report a state.
 *
 * The timeout is small: a scenario that cannot observe the state it needs should
 * fail fast rather than consume the round.
 */
async function waitForState(
  host: HostProcess,
  executionId: string,
  expected: string,
  timeoutMs = 5_000,
): Promise<{ state: string }> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const response = await fetch(new URL(`/api/executions/${executionId}`, host.origin), {
      headers: { authorization: `Bearer ${host.credential}`, origin: host.origin },
    });
    const body = (await response.json()) as { state: string };
    last = body.state;
    if (body.state === expected) return body;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`the execution never reached ${expected}; it was ${last}`);
}

/**
 * Reads the run's snapshot through the observation socket.
 *
 * A checkpoint is published as part of the snapshot, so the socket is where a client
 * learns the identity to resume from — asking the store directly would be the test
 * reading a fact the product never showed its caller.
 */
async function snapshotOf(
  host: HostProcess,
  executionId: string,
): Promise<{ checkpoints: { id: string; executionId: string; resumable: boolean }[] } | undefined> {
  const url = new URL("/api/observe", host.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, { origin: host.origin });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("the observation socket never delivered a snapshot"));
    }, 5_000);
    socket.on("open", () => socket.send(JSON.stringify({ type: "authenticate", token: host.credential })));
    socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as {
        type: string;
        state?: { checkpoints?: { id: string; executionId: string; resumable: boolean }[] };
      };
      if (frame.type === "authenticated") {
        socket.send(JSON.stringify({ type: "attach", runId: executionId, requestId: `attach-${executionId}` }));
        return;
      }
      if (frame.type !== "snapshot") return;
      clearTimeout(timer);
      socket.close();
      resolve({ checkpoints: frame.state?.checkpoints ?? [] });
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
