import { describe, expect, it } from "vitest";
import { readContinuationState } from "../../../src/run/resume-input.js";

/**
 * `docs/run-lifecycle.md` §Checkpoints: a checkpoint's `continuationRef` "resolves the call
 * graph, pending child results, goal counters, inbox and orchestration positions, and a
 * context manifest". The payload crosses a record boundary — written by one process, read
 * back possibly after a restart — so a field the composer needs can be absent through a
 * version skew rather than a programming error.
 *
 * `docs/testing/AGENTS.md` §Failure is a result: each refusal below is asserted by what the
 * reader returns, and the valid case proves the reader is not simply refusing everything.
 */

/** A payload with every field the writer produces, correct unless overridden. */
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    executionId: "run-1",
    generation: "2",
    calls: [{
      invocationId: "invocation-1",
      childExecutionId: "child-1",
      depth: 1,
      state: "settled",
      parentToolCallId: "tool-call-7",
      resultRef: "ohara://invocation/invocation-1?revision=1",
    }],
    unresolved: [],
    unlaunched: [],
    orchestration: [{ id: "delivery-1", conditionJson: "{}", state: "pending" }],
    inbox: [{
      id: "inbox-1", kind: "message", state: "accepted",
      payloadRef: "ohara://material/body?revision=1", sourceRefs: [],
    }],
    contextManifest: { tasks: [], findings: [], sources: [] },
    goal: { roundsConsumed: 1, roundCeiling: 12 },
    ...overrides,
  };
}

describe("the continuation a published payload records", () => {
  it("reads a complete payload back into the facts the composer takes", () => {
    const state = readContinuationState(payload());

    expect(state).toBeDefined();
    expect(state!.calls).toHaveLength(1);
    expect(state!.calls[0]!.resultRef).toBe("ohara://invocation/invocation-1?revision=1");
    expect(state!.inbox[0]!.id).toBe("inbox-1");
    expect(state!.goal).toEqual({ roundsConsumed: 1, roundCeiling: 12 });
  });

  it("refuses a payload that is not an object", () => {
    expect(readContinuationState(undefined)).toBeUndefined();
    expect(readContinuationState("a string")).toBeUndefined();
    expect(readContinuationState(null)).toBeUndefined();
  });

  it("refuses a payload whose call row is missing a field the composer writes", () => {
    // A call with no `childExecutionId` cannot be named, and one with no
    // `parentToolCallId` has no pending-call descriptor to relate it to its parent. Either
    // would be read as a child this continuation knows nothing about.
    const missingChild = payload({ calls: [{ ...(payload()["calls"] as object[])[0] as object, childExecutionId: undefined }] });
    expect(readContinuationState(missingChild)).toBeUndefined();

    const missingToolCall = payload({ calls: [{ ...(payload()["calls"] as object[])[0] as object, parentToolCallId: undefined }] });
    expect(readContinuationState(missingToolCall)).toBeUndefined();
  });

  it("refuses a payload whose manifest is not three string lists", () => {
    // The partition is the manifest's whole meaning: one list that is not a list would make
    // the composer print `[object Object]` into a prompt.
    expect(readContinuationState(payload({ contextManifest: { tasks: [], findings: [], sources: "none" } })))
      .toBeUndefined();
    expect(readContinuationState(payload({ contextManifest: { tasks: [], findings: [] } }))).toBeUndefined();
  });

  it("refuses a goal position that is not two numbers", () => {
    // A ceiling read as a string would compare wrongly against the consumed count, and the
    // resumed generation would either stop early or not at all.
    expect(readContinuationState(payload({ goal: { roundsConsumed: "1", roundCeiling: 12 } }))).toBeUndefined();
    expect(readContinuationState(payload({ goal: { roundsConsumed: 1 } }))).toBeUndefined();
  });

  it("accepts a payload with no goal, which a run before its first assessment has", () => {
    const state = readContinuationState(payload({ goal: undefined }));

    expect(state).toBeDefined();
    expect(state!.goal).toBeUndefined();
  });

  it("refuses an inbox row whose source references are not a list", () => {
    expect(readContinuationState(payload({
      inbox: [{ id: "i", kind: "message", state: "accepted", payloadRef: "ohara://material/b?revision=1", sourceRefs: null }],
    }))).toBeUndefined();
  });

  it("refuses an invocation reservation with no request identity", () => {
    // `unlaunched` exists so a reservation can be reconciled rather than forgotten; a row
    // with no request id names nothing to reconcile against.
    expect(readContinuationState(payload({ unlaunched: [{ invocationId: "i", state: "reserved" }] })))
      .toBeUndefined();
  });
});
