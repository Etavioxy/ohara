import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

async function open(): Promise<{ store: ExecutionStore; done: () => Promise<void> }> {
  const root = mkdtempSync(join(tmpdir(), "ohara-request-inbox-"));
  const store = await ExecutionStore.open(root);
  return { store, done: async () => { await store.close(); rmSync(root, { recursive: true, force: true }); } };
}

describe("continuation inbox and manifest", () => {
  it("reads the durable inbox, which is the table deliveries are written to", async () => {
    // `docs/run-lifecycle.md:140` lists "inbox and orchestration positions" among the facts
    // `continuationRef` resolves. The inbox is the table accepted messages are written to,
    // keyed by the recipient they were authorized for — not the requests table, which holds
    // control actions. Reading requests answered a different question.
    const { store, done } = await open();
    try {
      const executionId = "execution-inbox";
      store.recordExecution({
        id: executionId,
        role: "main",
        state: "running",
        revision: 1,
        rootRunId: executionId,
        activeGeneration: "1",
      });
      store.recordInboxEntry({
        id: "message-one",
        recipientId: executionId,
        senderId: "execution-sender",
        kind: "message",
        payloadRef: "ohara://message/message-one?revision=1",
        sourceRefs: ["ohara://material/brief?revision=1"],
        derivedFrom: [],
        state: "accepted",
      });

      expect(store.readInbox(executionId)).toEqual([
        {
          id: "message-one",
          recipientId: executionId,
          senderId: "execution-sender",
          kind: "message",
          payloadRef: "ohara://message/message-one?revision=1",
          sourceRefs: ["ohara://material/brief?revision=1"],
          derivedFrom: [],
          state: "accepted",
        },
      ]);
      expect(store.readInbox("another-execution")).toEqual([]);
    } finally {
      await done();
    }
  });

  it("names the execution a completed request produced, so the row can be reconciled", async () => {
    // The request row's `execution_id` is inserted as null at the claim, because the claim
    // happens before the effect when there is no execution yet. Without the association the
    // request-status endpoint reports a request that never became anything.
    const { store, done } = await open();
    try {
      const executionId = "execution-request";
      store.recordExecution({
        id: executionId,
        role: "main",
        state: "running",
        revision: 1,
        rootRunId: executionId,
        activeGeneration: "1",
      });
      store.recordRequest({
        id: "request-one",
        actorId: "host-user",
        payloadRef: "request-one",
        payloadHash: "hash-one",
        state: "claimed",
        resultRef: "{}",
      });
      store.completeRequest("request-one", "running", JSON.stringify({ requestId: "request-one", executionId }));
      store.recordRequestExecution("request-one", executionId);

      expect(store.readRequestExecution("request-one")).toBe(executionId);
    } finally {
      await done();
    }
  });

  it("keeps a null association rather than naming an execution that is not there", async () => {
    // `requests.execution_id` is a foreign key. A request whose outcome names an execution
    // the store does not hold keeps a null association: writing it would fail the constraint,
    // and inventing a row to satisfy it would attribute a stranger's request.
    const { store, done } = await open();
    try {
      store.recordRequest({
        id: "request-stray",
        actorId: "host-user",
        payloadRef: "request-stray",
        payloadHash: "hash-stray",
        state: "claimed",
        resultRef: "{}",
      });
      store.recordRequestExecution("request-stray", "execution-that-does-not-exist");

      expect(store.readRequestExecution("request-stray")).toBeUndefined();
    } finally {
      await done();
    }
  });
});
