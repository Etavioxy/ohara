/**
 * Scenario 02: a checkpoint resume keeps the source generation's later history.
 *
 * The scenario stops a running execution, resumes from the checkpoint the stop
 * captured, and reads the source generation back. The point is that resuming does
 * not delete or overwrite what the source generation produced after the
 * checkpoint.
 */

import { afterAll, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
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

async function get(host: HostProcess, path: string): Promise<Response> {
  return fetch(new URL(path, host.origin), {
    headers: { authorization: `Bearer ${host.credential}`, origin: host.origin },
  });
}

describe("scenario 02: a checkpoint resume keeps later history", () => {
  it.skip("stops an execution and reports it stopped rather than completed", async () => {
    // Blocked: the scripted provider answers in under 50ms, so the execution is
    // already `completed` before a stop can arrive. `fauxProvider`'s
    // `tokensPerSecond` and `tokenSize` do not pace the response, so a scenario
    // cannot manufacture the running window this step needs.
    //
    // The step is not wrong; the harness cannot produce the state it observes.
    // Unblocking it needs either a provider that can be held open, or a tool the
    // scripted response calls that blocks — and application tools are not wired
    // into the host yet.
    //
    // Measured since: the diagnosis above names the wrong cause. `fauxProvider`
    // does pace by `tokensPerSecond` — `scheduleChunk` waits
    // `estimateTokens(chunk) / tokensPerSecond` per chunk, and a stream driven
    // directly emits its first six chunks over 3.5s. What fails is that the
    // scripted provider never reaches the session. `stubProvider` puts
    // `streamSimple` in the configuration object that becomes an environment
    // variable, and a function does not survive `JSON.stringify`: the key is
    // gone before the host parses it. The remaining `api` is a random id owned by
    // the one provider instance, so nothing is registered under it. The session
    // records the refusal it then receives, verbatim:
    //
    //   stopReason: "error"
    //   errorMessage: "No API provider registered for api: faux:<timestamp>:<id>"
    //
    // An error settles the execution in under 50ms as `completed`, because a
    // session that never called a model is not an abort. So the state this step
    // looks for is missing for a reason that has nothing to do with speed, and
    // no scenario in this suite exercises the scripted model at all: scenario 01
    // only asserts that a start is accepted. Recorded as topic 3 in the design
    // repo's tickets; this check unblocks when that topic lands.
    const stub = stubProvider({
      tokensPerSecond: 1,
      responses: [fauxAssistantMessage([fauxText("working ".repeat(200))])],
    });
    const host = await startHost({ env: stub.environment() });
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

    // The stop has to arrive while the run is still going. The scripted response
    // streams slowly, and the scenario waits for the running state rather than
    // assuming a fixed delay.
    await waitForState(host, executionId, "running");

    const stopped = await post(host, "/api/requests", {
      requestId: "scenario-02-stop",
      action: { kind: "stop", executionId },
    });
    expect(stopped.status).toBe(202);

    // A stop settles as `stopped`, not as `completed`: the run did not reach its
    // goal, it was told to stop.
    const body = await waitForState(host, executionId, "stopping");
    expect(body.state).toBe("stopping");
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
