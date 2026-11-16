import { describe, expect, it } from "vitest";
import { reconcileOutstanding, isSettled } from "../../../app/link/pending-reconcile.js";
import { PendingRequests } from "../../../app/link/pending-requests.js";

/**
 * `docs/views/run-workspace.md`: a control is visibly pending until durable
 * acceptance, and after a network loss it is reconciled by the `(hostId,
 * requestId)` pair.
 *
 * The answer that was lost is the one no local callback ever sees, so the sweep
 * is the only thing that can end the pending state after a reconnect. These
 * checks are about what it does with the answers — which ones end an action, and
 * what happens when one of them cannot be read.
 */
function pending(): PendingRequests {
  const requests = new PendingRequests();
  requests.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });
  return requests;
}

describe("reconciling what the host has not answered", () => {
  it("reports the submission a terminal answer settles", () => {
    const requests = pending();

    return expect(reconcileOutstanding(requests, "host-a", async () => ({ requestId: "request-1", state: "stopped" })))
      .resolves.toEqual([
        { key: expect.objectContaining({ hostId: "host-a", requestId: "request-1" }), outcome: { requestId: "request-1", state: "stopped" } },
      ]);
  });

  it("leaves a submission pending while the host has not reached a terminal state", () => {
    // Acceptance is not completion. A `stopping` answer is progress, not the end,
    // and treating it as an end would stop showing the reader that the action is
    // still in flight.
    const requests = pending();

    return expect(reconcileOutstanding(requests, "host-a", async () => ({ requestId: "request-1", state: "stopping" })))
      .resolves.toEqual([]);
  });

  it("keeps asking about the other submissions when one read fails", () => {
    // A failed read is the case a reconnect is recovering from; giving up on the
    // rest would leave every other action pending for the same reason.
    const requests = new PendingRequests();
    requests.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });
    requests.submit({ hostId: "host-a", requestId: "request-2", executionId: "execution-b", answer: "stopping", answered: true });
    const asked: string[] = [];

    return expect(reconcileOutstanding(requests, "host-a", async (requestId) => {
      asked.push(requestId);
      if (requestId === "request-1") throw new Error("offline");
      return { requestId, state: "failed" };
    })).resolves.toEqual([
      { key: expect.objectContaining({ hostId: "host-a", requestId: "request-2" }), outcome: { requestId: "request-2", state: "failed" } },
    ]);
  });

  it("asks about nothing when nothing is pending", () => {
    const asked: string[] = [];

    return expect(reconcileOutstanding(new PendingRequests(), "host-a", async (requestId) => {
      asked.push(requestId);
      return { requestId, state: "stopped" };
    })).resolves.toEqual([]);
  });

  it("settles an interrupted execution's submission", () => {
    // `interrupted` is terminal to the run as well (`app/link/view-model.ts`
    // carries the same set). Leaving it out here would keep an action pending
    // for an execution the run itself says is finished.
    const requests = pending();

    return expect(reconcileOutstanding(requests, "host-a", async () => ({ requestId: "request-1", state: "interrupted" })))
      .resolves.toEqual([
        { key: expect.objectContaining({ hostId: "host-a", requestId: "request-1" }), outcome: { requestId: "request-1", state: "interrupted" } },
      ]);
  });

  it("leaves another host's submissions to that host", () => {
    // The transport is addressed to one host, so a request recorded against
    // another is not this client's to settle: reading it through this host would
    // pair one host's answer with another host's identity.
    const requests = new PendingRequests();
    requests.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });
    requests.submit({ hostId: "host-b", requestId: "request-1", executionId: "execution-b", answer: "stopping", answered: true });
    const asked: string[] = [];

    return expect(reconcileOutstanding(requests, "host-b", async (requestId) => {
      asked.push(requestId);
      return { requestId, state: "stopped" };
    })).resolves.toEqual([
      { key: expect.objectContaining({ hostId: "host-b", requestId: "request-1" }), outcome: { requestId: "request-1", state: "stopped" } },
    ]);
  });

  it("does not settle an action on a word that only describes progress", () => {
    // The failing case is what the reader sees: a row that never leaves the
    // status line reads as an action the host never finished.
    expect(["stopping", "running", "accepted"].some(isSettled)).toBe(false);
  });
});
