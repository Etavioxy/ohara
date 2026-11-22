import { describe, expect, it } from "vitest";
import { ControlClient, ControlRefusal, type ControlTransport } from "../../../app/link/control.js";

function transport(responses: { status: number; body: unknown }[]): ControlTransport & { sent: { path: string; body?: string }[] } {
  const sent: { path: string; body?: string }[] = [];
  const queue = [...responses];
  return {
    sent,
    async request(path, init) {
      sent.push({ path, ...(init.body === undefined ? {} : { body: init.body }) });
      const next = queue.shift();
      if (next === undefined) throw new Error("no queued response");
      return next;
    },
  };
}

describe("control client", () => {
  it("submits a stop with the selected execution and its revision", async () => {
    const wire = transport([{ status: 202, body: { requestId: "r1", state: "stopping", revision: 4 } }]);
    const client = new ControlClient(wire);

    const outcome = await client.stop({ executionId: "execution-1", expectedRevision: 3, requestId: "r1" });

    expect(outcome).toEqual({ requestId: "r1", state: "stopping", revision: 4 });
    expect(JSON.parse(wire.sent[0]!.body!)).toEqual({
      requestId: "r1",
      expectedRevision: 3,
      action: { kind: "stop", executionId: "execution-1" },
    });
  });

  it("submits under the identity the caller already recorded", async () => {
    // The reference has to exist before the request does: a journal written only
    // after the response arrives has nothing recorded for the loss it survives.
    const wire = transport([{ status: 202, body: { requestId: "chosen", state: "stopping", revision: 4 } }]);
    const client = new ControlClient(wire, { newRequestId: () => "minted" });

    const requestId = client.newRequestId();
    expect(requestId).toBe("minted");
    await client.stop({ executionId: "execution-1", expectedRevision: 3, requestId });

    expect(JSON.parse(wire.sent[0]!.body!).requestId).toBe("minted");
  });

  it("gives every submission its own request identity", async () => {
    // A repeated identity with a different payload is a conflict, so two
    // submissions must not share one.
    const wire = transport([
      { status: 202, body: { requestId: "r1", state: "stopping", revision: 4 } },
      { status: 202, body: { requestId: "r2", state: "stopping", revision: 5 } },
    ]);
    const client = new ControlClient(wire);

    // The caller mints each identity, so the client cannot produce two equals on
    // its own — what it can do is send what it was given, one per submission.
    await client.stop({ executionId: "execution-1", expectedRevision: 3, requestId: client.newRequestId() });
    await client.stop({ executionId: "execution-1", expectedRevision: 4, requestId: client.newRequestId() });

    const ids = wire.sent.map((entry) => (JSON.parse(entry.body!) as { requestId: string }).requestId);
    expect(new Set(ids).size).toBe(2);
  });

  it("reports acceptance separately from completion", async () => {
    // The host answers 202 with the accepted state; the execution has not
    // finished, and the client must not present it as finished.
    const wire = transport([{ status: 202, body: { requestId: "r1", state: "stopping", revision: 4 } }]);
    const client = new ControlClient(wire);

    const outcome = await client.stop({ executionId: "execution-1", expectedRevision: 3, requestId: "r1" });

    expect(outcome.state).toBe("stopping");
  });

  it("surfaces a stale revision as a conflict rather than retrying", async () => {
    const wire = transport([{ status: 409, body: { code: "revision_conflict" } }]);
    const client = new ControlClient(wire);

    // A refusal is distinguishable from a transport failure, because one settles
    // the submission and the other leaves it outstanding for reconciliation.
    await expect(client.stop({ executionId: "execution-1", expectedRevision: 1, requestId: "r1" }))
      .rejects.toMatchObject({ name: "ControlRefusal", message: "revision_conflict" });
  });

  it("tells a refusal apart from a failure that never reached the host", async () => {
    // The two are both exceptions and are not both answers: a refusal ends the
    // submission, and a lost response is the reason the reference exists.
    const refusal = transport([{ status: 503, body: { code: "host_unavailable" } }]);
    const lost = { request: () => Promise.reject(new Error("socket closed")) };

    const refused = await new ControlClient(refusal).stop({ executionId: "execution-1", expectedRevision: 1, requestId: "r1" })
      .catch((error: unknown) => error);
    const unreachable = await new ControlClient({ request: lost.request as ControlTransport["request"] })
      .stop({ executionId: "execution-1", expectedRevision: 1, requestId: "r2" }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ControlRefusal);
    expect(unreachable).not.toBeInstanceOf(ControlRefusal);
  });

  it("surfaces an unavailable host rather than pretending the action happened", async () => {
    const wire = transport([{ status: 503, body: { code: "host_unavailable" } }]);
    const client = new ControlClient(wire);

    await expect(client.stop({ executionId: "execution-1", expectedRevision: 3, requestId: "r1" })).rejects.toThrow("host_unavailable");
  });

  it("reconciles a submission by its request identity", async () => {
    const wire = transport([{ status: 200, body: { requestId: "r1", state: "stopped", revision: 5 } }]);
    const client = new ControlClient(wire);

    const outcome = await client.reconcile("r1");

    expect(outcome).toEqual({ requestId: "r1", state: "stopped", revision: 5 });
    expect(wire.sent[0]!.path).toBe("/api/requests/r1");
  });

  it("reconciles a refused submission as a refusal, not a malformed answer", async () => {
    // `docs/host-connection-protocol.md` §Request lookup: lookup "returns pending, completed
    // or failed outcome, with safe error and resulting references". A refused request never
    // produced an execution, so its answer has no revision — and a client that demanded one
    // would report `control_response_malformed` and leave the submission pending forever,
    // which is the outcome reconcile exists to prevent.
    const wire = transport([{
      status: 200,
      body: {
        requestId: "r1",
        state: "failed",
        error: { code: "rejected_action", message: "the superseded session would not stop" },
      },
    }]);
    const client = new ControlClient(wire);

    await expect(client.reconcile("r1")).rejects.toMatchObject({
      name: "ControlRefusal",
      message: "the superseded session would not stop",
    });
  });
});
