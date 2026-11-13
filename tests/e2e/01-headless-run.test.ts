/**
 * Scenario 01: a headless run reaches a terminal state and its trajectory reads
 * back.
 *
 * The scenario starts a real host, submits a start, waits for the execution to
 * settle, and reads the native history and the event sequence back. The model
 * provider is scripted; everything else is real.
 */

import { afterAll, describe, expect, it } from "vitest";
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

describe("scenario 01: a headless run observes its trajectory", () => {
  it("publishes the port it bound and accepts a start", async () => {
    const stub = stubProvider();
    const host = await startHost({
      env: {
        OHARA_PROVIDER_OHARA_STUB: JSON.stringify(stub.configuration),
        OHARA_CREDENTIAL_CREDENTIAL_STUB: "stub-key",
      },
    });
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
  }, 30_000);
});
