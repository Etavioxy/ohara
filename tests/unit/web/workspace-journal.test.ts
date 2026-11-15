import { describe, expect, it } from "vitest";
import { emptyWorkspace, applyIntent, type IntentContext } from "../../../app/link/workspace.js";

const AT: IntentContext = { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" };

/**
 * The journal records meaningful operations, and it records them honestly.
 *
 * `docs/app-workspace.md` §State and meaningful operations lists the operation
 * kinds, and a settlement journalled as `request_submitted` would say the reader
 * submitted something when the host answered. Replaying that journal would
 * present an answer as a new action, which is the one thing restoring must never
 * do.
 */
describe("the journal a settlement writes", () => {
  it("does not record a settlement as a submission", () => {
    const submitted = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { operation } = applyIntent(submitted, {
      kind: "request_settled", hostId: "host-1", requestId: "request-1",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-2" });

    expect(operation?.kind).not.toBe("request_submitted");
  });

  it("names the request it settles, so the two operations can be paired", () => {
    const submitted = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { operation } = applyIntent(submitted, {
      kind: "request_settled", hostId: "host-1", requestId: "request-1",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-2" });

    expect(operation).toMatchObject({ kind: "request_settled", requestId: "request-1" });
  });

  it("still writes a submission for a submission", () => {
    // The pair only reads as a pair if the first half is named for what it is.
    const { operation } = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT);

    expect(operation).toMatchObject({ kind: "request_submitted", requestId: "request-1" });
  });
});
