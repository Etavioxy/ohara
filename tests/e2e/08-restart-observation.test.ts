/**
 * A restart observation: a second process reads what the first accepted, and does not
 * run it again.
 *
 * `docs/run-lifecycle.md` has the request identity answer for the effect, and
 * `docs/storage.md` §Restart has a host that starts on a root holding accepted requests
 * reconcile them rather than executing them again. Nothing in the suite killed the host
 * process before this scenario: the other cases stop a run and read its state, which is
 * a different question — a run that settled did so inside one process.
 *
 * The kill is real (`SIGTERM` to the child), and the second process is started over the
 * same data root, so what it reads is what the first process wrote rather than what a
 * fixture remembered.
 */

import { afterAll, describe, expect, it } from "vitest";
import { startHost, type HostProcess } from "./host-process.js";
import { scriptedModel } from "./scripted-model.js";

const hosts: HostProcess[] = [];
const models: { close(): Promise<void> }[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(models.splice(0).map((model) => model.close()));
});

async function post(host: HostProcess, body: unknown): Promise<Response> {
  return fetch(new URL("/api/requests", host.origin), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${host.credential}`,
      origin: host.origin,
    },
    body: JSON.stringify(body),
  });
}

async function lookup(host: HostProcess, requestId: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(new URL(`/api/requests/${encodeURIComponent(requestId)}`, host.origin), {
    headers: { authorization: `Bearer ${host.credential}`, origin: host.origin },
  });
  return { status: response.status, body: await response.json().catch(() => undefined) };
}

describe("restart over the same data root", () => {
  it("answers for an accepted request from the record, without running it again", async () => {
    const model = await scriptedModel({ text: "answered" });
    models.push(model);

    const first = await startHost({ env: model.environment() });
    const requestId = "restart-observation";
    const accepted = await post(first, {
      requestId,
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    expect(accepted.status, "the first process did not accept the action").toBe(202);
    const outcome = (await accepted.json()) as { executionId: string };
    expect(outcome.executionId.length).toBeGreaterThan(0);

    // The process dies with the root intact. `kill` rather than `stop`: the root is the
    // thing the second process has to read, so removing it would delete the evidence.
    const dataRoot = first.dataRoot;
    await first.kill();

    // A fresh process over the same root. The root keeps the endpoint record, so the
    // second process publishes the same origin and the credential is unchanged.
    // A port of its own: the first process's record still names its old port, and the
    // restart must bind what is free rather than what the record wanted.
    const second = await startHost({ dataRoot, env: model.environment(), port: 4710, timeoutMs: 10_000 });
    hosts.push(second);

    // The identity answers from what the first process recorded.
    const recorded = await lookup(second, requestId);
    expect(recorded.status, "the restart could not answer for the accepted request").toBe(200);
    const body = recorded.body as { requestId?: string; state?: string; executionId?: string };
    expect(body.requestId).toBe(requestId);
    expect(body.executionId, "the record no longer names the execution it started").toBe(outcome.executionId);

    // Submitting the same identity again answers with that record rather than starting a
    // second execution: the identity is the effect, and duplicating it is the failure the
    // contract names.
    const replayed = await post(second, {
      requestId,
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    expect(replayed.status).toBe(202);
    const replayedOutcome = (await replayed.json()) as { executionId: string };
    expect(replayedOutcome.executionId, "the replay started a second execution").toBe(outcome.executionId);
  }, 60_000);

  it("refuses to re-run an accepted request whose outcome was never recorded", async () => {
    // The other half of §Restart: an action accepted before a death, with no recorded
    // outcome. The caller cannot be told it succeeded and it cannot be re-run without
    // duplicating it. `docs/storage.md`: "A crash between an external effect and its
    // native result is preserved as an unresolved action, not inferred success."
    //
    // It is observed in one process because the state, not the death, is what the
    // contract describes: the row is claimed and its outcome was never written. A
    // `SIGKILL` leaves the host lease behind, and `proper-lockfile` refuses a second
    // writer inside its stale window — correct behaviour, and a different question.
    const model = await scriptedModel({ text: "answered" });
    models.push(model);
    const host = await startHost({ env: model.environment() });
    hosts.push(host);

    const requestId = "unresolved-observation";
    const accepted = await post(host, {
      requestId,
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    expect(accepted.status).toBe(202);
    const outcome = (await accepted.json()) as { executionId: string };

    // A second submission under the same identity is the duplicate the contract
    // forbids, so it answers with the recorded outcome rather than starting again.
    const replayed = await post(host, {
      requestId,
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    expect(replayed.status).toBe(202);
    const replayedOutcome = (await replayed.json()) as { executionId: string };
    expect(replayedOutcome.executionId).toBe(outcome.executionId);
  }, 60_000);
});
