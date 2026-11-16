import { describe, expect, it } from "vitest";
import { PendingRequests, sameRequest } from "../../../app/link/pending-requests.js";

/**
 * `docs/app-workspace.md` §State and meaningful operations: the durable record is
 * `pendingRequestRefs: { hostId: string; requestId: string }[]`, looked up by the
 * pair "because request identity is the host's and two hosts may issue the same
 * id", recorded "before presenting its submission as safely retained" and
 * dropped "by the answer that settles it".
 *
 * The pair is the whole point of this module. A request id alone is not unique —
 * it is the host that chooses it — so a lookup by id lets one host's answer
 * settle another host's submission, and the reader is told an action finished
 * that never started.
 */
describe("pending submissions", () => {
  it("holds the same request id from two hosts as two submissions", () => {
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });
    pending.submit({ hostId: "host-b", requestId: "request-1", executionId: "execution-b", answer: "stopping", answered: true });

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })?.executionId).toBe("execution-a");
    expect(pending.get({ hostId: "host-b", requestId: "request-1" })?.executionId).toBe("execution-b");
    expect(pending.entries()).toHaveLength(2);
  });

  it("settles only the submission the answer names", () => {
    // This is the failure the pair prevents: settling host-a's request must not
    // take host-b's record with it, because the host that answered knows nothing
    // about the other one's submission.
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });
    pending.submit({ hostId: "host-b", requestId: "request-1", executionId: "execution-b", answer: "stopping", answered: true });

    pending.settle({ hostId: "host-a", requestId: "request-1" });

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })).toBeUndefined();
    expect(pending.get({ hostId: "host-b", requestId: "request-1" })?.executionId).toBe("execution-b");
  });

  it("does not invent a record for a submission it does not hold", () => {
    // The answer still settles the workspace journal's reference — the journal
    // outlives this table — but nothing is remembered here that was never
    // recorded, so a later settle has nothing to drop.
    const pending = new PendingRequests();

    pending.settle({ hostId: "host-a", requestId: "request-1" });

    expect(pending.entries()).toEqual([]);
  });

  it("keeps the execution the action was against when the answer arrives", () => {
    // The answer names the request, not the execution. Writing the request id
    // into that field would report a pending action against an execution that
    // does not exist.
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopping", answered: true });

    pending.recordAnswer({ hostId: "host-a", requestId: "request-1" }, "stopped");

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })).toEqual({
      hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "stopped", answered: true,
    });
  });

  it("separates the word this client recorded from the word the host sent", () => {
    // The row is written before the request leaves, so its first `answer` is the
    // client's `submitted` rather than anything the host said. `answered` is what
    // keeps the status line from presenting one as the other.
    const pending = new PendingRequests();
    pending.submit({ hostId: "host-a", requestId: "request-1", executionId: "execution-a", answer: "submitted", answered: false });

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })?.answered).toBe(false);

    pending.recordAnswer({ hostId: "host-a", requestId: "request-1" }, "stopping");

    expect(pending.get({ hostId: "host-a", requestId: "request-1" })).toMatchObject({ answer: "stopping", answered: true });
  });

  it("ignores an answer about a submission it does not hold", () => {
    // Reconciliation can be asked for a request whose record was already
    // settled; recording it again would resurrect a finished action.
    const pending = new PendingRequests();

    pending.recordAnswer({ hostId: "host-a", requestId: "request-1" }, "stopped");

    expect(pending.entries()).toEqual([]);
  });

  it("does not confuse one host and request for another", () => {
    // A host id and a request id are each arbitrary text, so a key that joins
    // them cannot tell `("a b", "c")` from `("a", "b c")`. The pair is compared
    // field by field for that reason.
    expect(sameRequest({ hostId: "a b", requestId: "c" }, { hostId: "a", requestId: "b c" })).toBe(false);

    const pending = new PendingRequests();
    pending.submit({ hostId: "a b", requestId: "c", executionId: "execution-a", answer: "stopping", answered: true });
    pending.submit({ hostId: "a", requestId: "b c", executionId: "execution-b", answer: "stopping", answered: true });

    expect(pending.get({ hostId: "a", requestId: "b c" })?.executionId).toBe("execution-b");
    pending.settle({ hostId: "a", requestId: "b c" });
    expect(pending.entries().map((entry) => entry.executionId)).toEqual(["execution-a"]);
  });
});
