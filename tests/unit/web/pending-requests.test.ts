import { describe, expect, it } from "vitest";
import {
  applyIntent, emptyWorkspace, type IntentContext, type WorkspaceSnapshot,
} from "../../../app/link/workspace.js";

const AT: IntentContext = { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" };

/**
 * `docs/app-workspace.md` §State and meaningful operations: "A durable request
 * reference is stored before presenting its submission as safely retained."
 *
 * The two halves of that sentence are one rule: the ref goes into the snapshot
 * the device keeps, and only then may the interface say the submission is safe.
 * A ref held only in memory is gone on reload, so the interface would have
 * claimed retention it did not have.
 */
describe("pending request references", () => {
  it("records the reference in the snapshot, not only beside it", () => {
    const { snapshot, operation } = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "http://127.0.0.1:4600", requestId: "request-1",
    }, AT);

    expect(snapshot.pendingRequestRefs).toEqual([{ hostId: "http://127.0.0.1:4600", requestId: "request-1" }]);
    expect(operation).toMatchObject({ kind: "request_submitted", requestId: "request-1" });
  });

  it("keeps the reference across an unrelated layout change", () => {
    // A view opening after a submission does not settle it. Only the host's
    // answer does, so the ref has to sit in the snapshot rather than in the
    // operation that happened to be current.
    const submitted = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { snapshot } = applyIntent(submitted, {
      kind: "open", viewId: "view-run",
      view: { hostId: "host-1", kind: "run", target: { recordRef: "ohara://execution/run-1" }, viewState: {} },
      placement: "tab",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    expect(snapshot.pendingRequestRefs).toHaveLength(1);
  });

  it("drops the reference once the host reports the outcome", () => {
    const submitted: WorkspaceSnapshot = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { snapshot } = applyIntent(submitted, { kind: "request_settled", requestId: "request-1" }, {
      at: "2026-01-02T09:02:00.000Z", operationId: "op-2",
    });

    expect(snapshot.pendingRequestRefs).toEqual([]);
  });

  it("does not settle a reference it was not asked about", () => {
    const submitted = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { snapshot } = applyIntent(submitted, { kind: "request_settled", requestId: "request-2" }, {
      at: "2026-01-02T09:02:00.000Z", operationId: "op-2",
    });

    expect(snapshot.pendingRequestRefs.map((ref) => ref.requestId)).toEqual(["request-1"]);
  });

  it("does not record the same reference twice", () => {
    // Reconciling a lost response reads the same request again; a second
    // submission of one identity is still one pending action.
    const first = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;

    const { snapshot } = applyIntent(first, {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    expect(snapshot.pendingRequestRefs).toHaveLength(1);
  });

  it("tells the same reference apart on two hosts", () => {
    // Request identity is the host's, so the address is part of the pair. An id
    // alone would let one host's answer settle another host's request.
    const first = applyIntent(emptyWorkspace("profile-1"), {
      kind: "request_submitted", hostId: "host-1", requestId: "request-1",
    }, AT).snapshot;
    const { snapshot } = applyIntent(first, {
      kind: "request_submitted", hostId: "host-2", requestId: "request-1",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    expect(snapshot.pendingRequestRefs).toEqual([
      { hostId: "host-1", requestId: "request-1" },
      { hostId: "host-2", requestId: "request-1" },
    ]);
  });
});
