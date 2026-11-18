import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

/**
 * `docs/storage.md` §Schema names the `invocations`, `goals` and `inbox` tables.
 * A table with no store method is a schema the host cannot write, so every claim
 * that an invocation, a goal round or a message is persisted would be false.
 *
 * Each test reopens the store: a row that only exists in the first process is
 * not persisted, and reading it back through the same handle would not show that.
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-records-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("invocation records", () => {
  it("survives a reopen", async () => {
    const dir = await root();
    const first = await ExecutionStore.open(dir);
    first.recordInvocation({
      invocationId: "invocation-1",
      requestId: "request-1",
      callerExecutionId: "execution-1",
      depth: 1,
      state: "pending",
      parentToolCallId: "call-1",
      payloadHash: "hash-1",
    });
    await first.close();

    const second = await ExecutionStore.open(dir);
    try {
      // A restart reconciles against this row; one that lived only in the first
      // process would leave the restart with nothing to find.
      expect(second.readInvocation("invocation-1")).toMatchObject({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
      payloadHash: "hash-1",
      });
    } finally {
      await second.close();
    }
  });

  it("finds an invocation by the request identity a restart reconciles against", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordInvocation({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
      payloadHash: "hash-1",
      });

      expect(store.readInvocationByRequest("request-1")?.invocationId).toBe("invocation-1");
      expect(store.readInvocationByRequest("request-2")).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("refuses a second invocation claiming the same request identity", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const row = {
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
      payloadHash: "hash-1",
      };
      store.recordInvocation(row);

      // `docs/storage.md` §Schema makes `request_id` unique, and the runtime
      // refuses a repeated request from a different caller with
      // `request_id_conflict`. The store refuses it too rather than letting a
      // second invocation claim an identity that already has a result slot.
      expect(() => store.recordInvocation({ ...row, invocationId: "invocation-2" })).toThrow();
      expect(store.readInvocationByRequest("request-1")?.invocationId).toBe("invocation-1");
    } finally {
      await store.close();
    }
  });

  it("accepts a repeated write of the same invocation as the same row", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const row = {
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
      payloadHash: "hash-1",
      };
      store.recordInvocation(row);
      // The runtime writes the record on every state it reaches, so the same
      // invocation arriving twice is ordinary rather than a conflict.
      store.recordInvocation(row);

      expect(store.readInvocation("invocation-1")?.state).toBe("pending");
    } finally {
      await store.close();
    }
  });

  it("moves the row to the state a repeated write carries", async () => {
    // The runtime calls `recordInvocation` on every state it reaches, so the
    // write is an upsert rather than an insert followed by a separate update.
    // An insert that ignored the conflict would leave the row at `pending`
    // forever, and a restart would reconcile a slot the host had already
    // decided.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const row = {
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
        payloadHash: "hash-1",
      };
      store.recordInvocation(row);
      store.recordInvocation({ ...row, state: "settled" });

      expect(store.readInvocation("invocation-1")?.state).toBe("settled");
    } finally {
      await store.close();
    }
  });

  it("keeps the child identity a later write does not repeat", async () => {
    // The runtime learns the child identity after the row exists, and a later
    // state carries no child. Overwriting with null would erase the identity
    // cancellation propagates over after a restart.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordExecution({
        id: "child-1", rootRunId: "execution-1", role: "child",
        parentId: "execution-1", activeGeneration: "1", state: "running", revision: 1,
      });
      const row = {
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
        payloadHash: "hash-1",
      };
      store.recordInvocation(row);
      store.recordInvocation({ ...row, childExecutionId: "child-1" });
      store.recordInvocation({ ...row, state: "settled" });

      expect(store.readInvocation("invocation-1")?.childExecutionId).toBe("child-1");
    } finally {
      await store.close();
    }
  });

  it("moves a slot to its settled state and keeps the result reference", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordInvocation({
        invocationId: "invocation-1",
        requestId: "request-1",
        callerExecutionId: "execution-1",
        depth: 1,
        state: "pending",
        parentToolCallId: "call-1",
      payloadHash: "hash-1",
      });
      store.updateInvocation({
        invocationId: "invocation-1",
        state: "settled",
        childExecutionId: "child-1",
        resultRef: "ohara://invocation/invocation-1?revision=1",
      });

      expect(store.readInvocation("invocation-1")).toMatchObject({
        state: "settled",
        childExecutionId: "child-1",
        resultRef: "ohara://invocation/invocation-1?revision=1",
      });
    } finally {
      await store.close();
    }
  });

  it("reads the invocations one caller owns, which cancellation propagates over", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      for (const [invocationId, callerExecutionId] of [
        ["invocation-1", "execution-1"],
        ["invocation-2", "execution-1"],
        ["invocation-3", "execution-2"],
      ] as const) {
        store.recordInvocation({
          invocationId,
          requestId: `request-${invocationId}`,
          callerExecutionId,
          depth: 1,
          state: "pending",
          parentToolCallId: `call-${invocationId}`,
          payloadHash: `hash-${invocationId}`,
        });
      }

      expect(store.readInvocationsOf("execution-1").map((row) => row.invocationId)).toEqual([
        "invocation-1",
        "invocation-2",
      ]);
    } finally {
      await store.close();
    }
  });
});

describe("goal round records", () => {
  it("survives a reopen with its ceiling", async () => {
    const dir = await root();
    const first = await ExecutionStore.open(dir);
    first.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    first.recordGoal({ executionId: "execution-1", roundsConsumed: 3, roundCeiling: 5 });
    await first.close();

    const second = await ExecutionStore.open(dir);
    try {
      // A count without its ceiling cannot tell an exhausted goal from a fresh
      // one, so both are stored.
      expect(second.readGoal("execution-1")).toEqual({
        executionId: "execution-1",
        roundsConsumed: 3,
        roundCeiling: 5,
      });
    } finally {
      await second.close();
    }
  });

  it("replaces the count rather than adding a second row", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordGoal({ executionId: "execution-1", roundsConsumed: 1, roundCeiling: 5 });
      store.recordGoal({ executionId: "execution-1", roundsConsumed: 2, roundCeiling: 5 });

      expect(store.readGoal("execution-1")?.roundsConsumed).toBe(2);
    } finally {
      await store.close();
    }
  });

  it("reports an execution with no goal record as having none", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      expect(store.readGoal("execution-1")).toBeUndefined();
    } finally {
      await store.close();
    }
  });
});

describe("web search response ownership", () => {
  it("survives a reopen with the execution and policy that own it", async () => {
    // `docs/tool-execution.md` §Web Search extension: "The host records which
    // execution and policies own each returned response ID." The cache root is
    // process-wide, so this record is the only thing that can tell one session's
    // fetched content from another's.
    const dir = await root();
    const first = await ExecutionStore.open(dir);
    first.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    first.recordWebSearchResponse({
      responseId: "response-1",
      executionId: "execution-1",
      policyRef: "ohara://policy/execution-1?revision=1",
      recordedAt: "2026-11-18T00:00:00.000Z",
    });
    await first.close();

    const second = await ExecutionStore.open(dir);
    try {
      expect(second.readWebSearchResponse("response-1")).toEqual({
        responseId: "response-1",
        executionId: "execution-1",
        policyRef: "ohara://policy/execution-1?revision=1",
        recordedAt: "2026-11-18T00:00:00.000Z",
      });
    } finally {
      await second.close();
    }
  });

  it("reports a response ID the host never recorded as unowned", async () => {
    // An unrecorded ID is either another session's or one this host did not
    // produce, so the guard refuses it rather than serving it.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      expect(store.readWebSearchResponse("response-9")).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("keeps the first owner rather than letting a later record take it over", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordExecution({
        id: "execution-2", rootRunId: "execution-2", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordWebSearchResponse({
        responseId: "response-1",
        executionId: "execution-1",
        policyRef: "ohara://policy/execution-1?revision=1",
        recordedAt: "2026-11-18T00:00:00.000Z",
      });
      store.recordWebSearchResponse({
        responseId: "response-1",
        executionId: "execution-2",
        policyRef: "ohara://policy/execution-2?revision=1",
        recordedAt: "2026-11-18T00:00:01.000Z",
      });

      expect(store.readWebSearchResponse("response-1")?.executionId).toBe("execution-1");
    } finally {
      await store.close();
    }
  });
});

describe("inbox records", () => {  it("survives a reopen with its provenance", async () => {
    const dir = await root();
    const first = await ExecutionStore.open(dir);
    first.recordInboxEntry({
      id: "message-1",
      recipientId: "execution-2",
      senderId: "execution-1",
      kind: "message",
      payloadRef: "ohara://message/message-1?revision=1",
      sourceRefs: ["ohara://material/notes?revision=1"],
      derivedFrom: ["ohara://material/wider?revision=1"],
      state: "accepted",
    });
    await first.close();

    const second = await ExecutionStore.open(dir);
    try {
      // `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a
      // durable recipient inbox." An inbox in memory is not durable.
      expect(second.readInbox("execution-2")).toEqual([
        {
          id: "message-1",
          recipientId: "execution-2",
          senderId: "execution-1",
          kind: "message",
          payloadRef: "ohara://message/message-1?revision=1",
          sourceRefs: ["ohara://material/notes?revision=1"],
          derivedFrom: ["ohara://material/wider?revision=1"],
          state: "accepted",
        },
      ]);
    } finally {
      await second.close();
    }
  });

  it("refuses a repeated message identity", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const row = {
        id: "message-1",
        recipientId: "execution-2",
        kind: "message",
        payloadRef: "ohara://message/message-1?revision=1",
        sourceRefs: [],
        derivedFrom: [],
        state: "accepted",
      };
      store.recordInboxEntry(row);

      // The primary key refuses the repeat, so a duplicate cannot be delivered
      // twice by a caller that forgot to check.
      expect(() => store.recordInboxEntry(row)).toThrow();
    } finally {
      await store.close();
    }
  });

  it("marks an entry delivered so a second boundary does not repeat it", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordInboxEntry({
        id: "message-1",
        recipientId: "execution-2",
        kind: "message",
        payloadRef: "ohara://message/message-1?revision=1",
        sourceRefs: [],
        derivedFrom: [],
        state: "accepted",
      });
      store.markInboxDelivered("message-1", "entry-1");

      expect(store.readInbox("execution-2")[0]).toMatchObject({
        state: "delivered",
        nativeInputEntryId: "entry-1",
      });
    } finally {
      await store.close();
    }
  });
});

describe("orchestration records", () => {
  it("survives a reopen with its condition", async () => {
    const dir = await root();
    const first = await ExecutionStore.open(dir);
    first.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    first.recordOrchestration({
      id: "delivery-1",
      executionId: "execution-1",
      generation: "1",
      conditionJson: JSON.stringify({ kind: "time", at: "2026-01-02T00:00:00.000Z" }),
      promptRef: "ohara://material/prompt-1?revision=1",
      state: "pending",
    });
    await first.close();

    const second = await ExecutionStore.open(dir);
    try {
      // A delivery that lived only in the first process would fire again after
      // the restart, or never fire at all.
      expect(second.readOrchestration("delivery-1")).toMatchObject({
        executionId: "execution-1",
        generation: "1",
        promptRef: "ohara://material/prompt-1?revision=1",
        state: "pending",
      });
    } finally {
      await second.close();
    }
  });

  it("moves a delivery to the state it reached", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordOrchestration({
        id: "delivery-1",
        executionId: "execution-1",
        generation: "1",
        conditionJson: JSON.stringify({ kind: "initial" }),
        promptRef: "p",
        state: "pending",
      });
      store.updateOrchestrationState("delivery-1", "invalidated");

      expect(store.readOrchestration("delivery-1")?.state).toBe("invalidated");
    } finally {
      await store.close();
    }
  });

  it("reads the deliveries one execution owns, which a stop invalidates", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      for (const executionId of ["execution-1", "execution-1", "execution-2"]) {
        store.recordExecution({
          id: executionId, rootRunId: executionId, role: "main",
          activeGeneration: "1", state: "running", revision: 1,
        });
      }
      store.recordOrchestration({
        id: "delivery-1", executionId: "execution-1", generation: "1",
        conditionJson: "{}", promptRef: "p", state: "pending",
      });
      store.recordOrchestration({
        id: "delivery-2", executionId: "execution-1", generation: "2",
        conditionJson: "{}", promptRef: "p", state: "pending",
      });
      store.recordOrchestration({
        id: "delivery-3", executionId: "execution-2", generation: "1",
        conditionJson: "{}", promptRef: "p", state: "pending",
      });

      // A stop cancels the work the execution owns, and that work is not
      // confined to one generation.
      expect(store.readOrchestrationOf("execution-1").map((row) => row.id)).toEqual(["delivery-1", "delivery-2"]);
    } finally {
      await store.close();
    }
  });
});
