import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-events-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function seeded(): Promise<ExecutionStore> {
  const store = await ExecutionStore.open(await root());
  store.recordExecution({
    id: "execution-1",
    rootRunId: "execution-1",
    role: "main",
    activeGeneration: "1",
    state: "running",
    revision: 1,
  });
  store.recordGeneration({
    executionId: "execution-1",
    generation: "1",
    sessionId: "session-1",
    scopeRef: "ohara://scope/main?revision=1",
    configurationRef: "ohara://configuration/runtime?revision=1",
    readPolicies: [],
    state: "running",
  });
  return store;
}

describe("ExecutionStore events", () => {
  it("appends an event and reads it back", async () => {
    const store = await seeded();

    const appended = store.appendEvent({
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "1",
      kind: "message_end",
      sourceKey: "op-1:message_end:1",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:00Z",
    });

    expect(appended.seq).toBe(1);
    expect(store.readEvents("execution-1", () => true)).toHaveLength(1);
    await store.close();
  });

  it("makes reconciliation idempotent through the unique source key", async () => {
    const store = await seeded();
    const event = {
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "1",
      kind: "message_end" as const,
      sourceKey: "op-1:message_end:1",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:00Z",
    };

    const first = store.appendEvent(event);
    const second = store.appendEvent(event);

    expect(second.seq).toBe(first.seq);
    expect(second.inserted).toBe(false);
    expect(store.readEvents("execution-1", () => true)).toHaveLength(1);
    await store.close();
  });

  it("notifies observers only for an event it actually inserted", async () => {
    const executionStore = await seeded();
    const seen: number[] = [];
    executionStore.onEvent((_event, seq) => seen.push(seq));
    const event = {
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "1",
      kind: "message_end" as const,
      sourceKey: "op-1:message_end:1",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:00Z",
    };

    const first = executionStore.appendEvent(event);
    // A duplicate changes nothing, so re-publishing it would deliver the same
    // event twice.
    executionStore.appendEvent(event);

    expect(seen).toEqual([first.seq]);
    await executionStore.close();
  });

  it("orders events by sequence and filters by generation", async () => {
    const store = await seeded();
    store.recordGeneration({
      executionId: "execution-1",
      generation: "2",
      sessionId: "session-2",
      scopeRef: "ohara://scope/main?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      readPolicies: [],
      state: "running",
    });

    store.appendEvent({
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "1",
      kind: "message_end",
      sourceKey: "a",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:00Z",
    });
    store.appendEvent({
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "2",
      kind: "message_end",
      sourceKey: "b",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:01Z",
    });

    expect(store.readEvents("execution-1", () => true).map((event) => event.sourceKey)).toEqual(["a", "b"]);
    expect(store.readEvents("execution-1", () => true, { generation: "2" }).map((event) => event.sourceKey)).toEqual(["b"]);
    await store.close();
  });

  it("does not copy a message body into the event row", async () => {
    const store = await seeded();
    store.appendEvent({
      rootRunId: "execution-1",
      executionId: "execution-1",
      generation: "1",
      kind: "message_end",
      sourceKey: "op-1:message_end:1",
      nativeSessionId: "session-1",
      nativeEntryId: "entry-1",
      policyRef: "ohara://policy/default?revision=1",
      recordedAt: "2026-01-01T00:00:00Z",
    });

    const [event] = store.readEvents("execution-1", () => true);

    expect(event).toMatchObject({ nativeSessionId: "session-1", nativeEntryId: "entry-1" });
    expect(JSON.stringify(event)).not.toContain("message body");
    await store.close();
  });

  it("indexes native entries with their parent relation", async () => {
    const store = await seeded();
    store.recordNativeEntry({
      sessionId: "session-1",
      entryId: "entry-2",
      parentEntryId: "entry-1",
      position: 1,
      sessionLocator: "sessions/session-1.jsonl",
    });
    store.recordNativeEntry({
      sessionId: "session-1",
      entryId: "entry-1",
      position: 0,
      sessionLocator: "sessions/session-1.jsonl",
    });

    const entries = store.readNativeEntries("session-1");

    expect(entries.map((entry) => entry.entryId)).toEqual(["entry-1", "entry-2"]);
    expect(entries[1]?.parentEntryId).toBe("entry-1");
    await store.close();
  });
});
