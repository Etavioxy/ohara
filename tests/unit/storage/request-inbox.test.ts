import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

async function open(): Promise<{ store: ExecutionStore; root: string; done: () => Promise<void> }> {
  const root = mkdtempSync(join(tmpdir(), "ohara-request-inbox-"));
  const store = await ExecutionStore.open(root);
  return { store, root, done: async () => { await store.close(); rmSync(root, { recursive: true, force: true }); } };
}

describe("the inbox a continuation resolves", () => {
  it("names the requests an execution produced, not the invocations under it", async () => {
    // `docs/run-lifecycle.md:140` lists "inbox and orchestration positions" among the facts
    // `continuationRef` resolves. The inbox is the requests the execution accepted; an
    // invocation is a child call, which is a different set — reading request ids off the
    // invocation rows answered a question nobody asked.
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
      const first = { requestId: "request-one", accepted: true, state: "running", executionId, revision: 1 };
      store.recordRequest({
        id: "request-one",
        actorId: "host-user",
        payloadRef: "request-one",
        payloadHash: "hash-one",
        state: "claimed",
        resultRef: "{}",
      });
      store.completeRequest("request-one", "running", JSON.stringify(first));
      // The claim cannot name the execution: it happens before the effect, when the row does
      // not exist yet. The association is made from the outcome, after the effect landed.
      store.recordRequestExecution("request-one", executionId);

      expect(store.readRequestsOf(executionId)).toEqual([
        { requestId: "request-one", state: "running", resultRef: JSON.stringify(first) },
      ]);
      expect(store.readRequestsOf("some-other-execution")).toEqual([]);
    } finally {
      await done();
    }
  });

  it("keeps a null association rather than naming an execution that is not there", async () => {
    // `requests.execution_id` is a foreign key. A request whose outcome names an execution
    // the store does not hold keeps a null association: writing it would fail the constraint,
    // and inventing a row to satisfy it would put a stranger's request in someone's inbox.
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

      expect(store.readRequestsOf("execution-that-does-not-exist")).toEqual([]);
    } finally {
      await done();
    }
  });
});
