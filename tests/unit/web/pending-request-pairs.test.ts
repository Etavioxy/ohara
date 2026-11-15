import { describe, expect, it } from "vitest";
import { PendingRequests, pendingRequestKey } from "../../../app/link/pending-requests.js";

/**
 * `docs/app-workspace.md` §State and meaningful operations: "Pending requests are
 * looked up by the `(hostId, requestId)` pair, because request identity is the
 * host's and two hosts may issue the same id; missing outcomes remain unknown
 * until reconciliation or explicit user action. A submission is recorded before
 * its acceptance is presented, and its reference is dropped by the answer that
 * settles it."
 *
 * The pair is the whole point of this module. A request id alone is not unique —
 * it is the host that chooses it — so a map keyed by id lets one host's answer
 * settle another host's submission, and the reader is told an action finished
 * that never started.
 */
describe("pending submissions", () => {
  it("holds the same request id from two hosts as two submissions", () => {
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", acceptedState: "stopping" });
    pending.submit({ hostId: "host-b", requestId: "request-1", executionId: "execution-b", acceptedState: "stopping" });

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })?.executionId).toBe("execution-a");
    expect(pending.get({ hostId: "host-b", requestId: "request-1" })?.executionId).toBe("execution-b");
    expect(pending.entries()).toHaveLength(2);
  });

  it("settles only the submission the answer names", () => {
    // This is the failure the pair prevents: settling host-a's request must not
    // take host-b's record with it, because the host that answered knows nothing
    // about the other one's submission.
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", acceptedState: "stopping" });
    pending.submit({ hostId: "host-b", requestId: "request-1", executionId: "execution-b", acceptedState: "stopping" });

    expect(pending.settle({ hostId: "host-a", requestId: "request-1" })).toBe(true);

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })).toBeUndefined();
    expect(pending.get({ hostId: "host-b", requestId: "request-1" })?.executionId).toBe("execution-b");
  });

  it("reports settling a submission it does not hold", () => {
    // The shell only tells the workspace snapshot to drop a reference when this
    // answer is true; claiming a settlement it did not make would delete a
    // reference the snapshot still needs.
    const pending = new PendingRequests();

    expect(pending.settle({ hostId: "host-a", requestId: "request-1" })).toBe(false);
  });

  it("keeps the execution the action was against when the answer arrives", () => {
    // The answer names the request, not the execution. Writing the request id
    // into that field would report a pending action against an execution that
    // does not exist.
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", acceptedState: "stopping" });

    pending.accept({ hostId: "host-a", requestId: "request-1" }, "stopped");

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })).toEqual({
      hostId: "host-a", requestId: "request-1", executionId: "execution-a", acceptedState: "stopped",
    });
  });

  it("ignores an answer about a submission it does not hold", () => {
    // Reconciliation can be asked for a request whose record was already
    // settled; recording it again would resurrect a finished action.
    const pending = new PendingRequests();

    pending.accept({ hostId: "host-a", requestId: "request-1" }, "stopped");

    expect(pending.entries()).toEqual([]);
  });

  it("separates the submissions of one host from another", () => {
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", acceptedState: "stopping" });
    pending.submit({ hostId: "host-b", requestId: "request-2", executionId: "execution-b", acceptedState: "stopping" });

    expect(pending.entriesForHost("host-a").map((entry) => entry.requestId)).toEqual(["request-1"]);
  });

  it("cannot be keyed by half a pair", () => {
    // Two different pairs must not produce the same key, which a separator that
    // can occur in a host or request id would allow.
    expect(pendingRequestKey({ hostId: "host-a", requestId: "b" }))
      .not.toBe(pendingRequestKey({ hostId: "host-a-b", requestId: "" }));
  });
});
