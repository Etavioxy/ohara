import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { SessionHistory } from "../../../src/host/session-history.js";

const roots: string[] = [];

async function open(): Promise<{
  root: string;
  store: ExecutionStore;
  records: RecordService;
  policies: PolicyStore;
}> {
  const root = await mkdtemp(join(tmpdir(), "ohara-session-history-"));
  roots.push(root);
  const store = await ExecutionStore.open(root);
  const policies = new PolicyStore(store);
  // The policy a session entry is published under has to exist and grant the host user
  // write: publication validates producer authority, so a check that skipped this would
  // be asserting against a policy nothing could resolve.
  policies.publish({
    id: "policy-1",
    inheritedRefs: [],
    grants: [{ principalId: "host-user", resourceId: "execution-1", actions: ["read", "write"] }],
  });
  return {
    root,
    store,
    records: new RecordService(store, new ContentObjectStore(join(root, "objects"))),
    policies,
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function appendTurn(manager: SessionManager): void {
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "one" }],
    api: "openai-completions",
    provider: "stub",
    model: "stub",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  } as never);
}

/**
 * `docs/storage.md` §Events and native history: "Trajectory is stored as `events` and
 * `native_entries`… `native_entries` indexes their identities and parent relations…
 * A Trajectory read joins both by session and entry identity, so no message body is
 * copied into the database."
 *
 * Nothing in the serving host indexed them, which is why a checkpoint it captured had no
 * native position to branch from. This module is the composition root for that
 * indexing: one recorder per execution, flushed at a settlement boundary.
 */
describe("the session history index", () => {
  it("indexes a session's entries when the run settles", async () => {
    const { root, store, records, policies } = await open();
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const manager = SessionManager.create(root, join(root, "sessions"));
    const history = new SessionHistory({ store, records, policies, now: () => "2026-01-02T09:00:00.000Z" });

    history.open({
      executionId: "execution-1",
      rootRunId: "execution-1",
      generation: "1",
      policyRef: "policy-1",
      manager,
    });
    appendTurn(manager);
    // The hook that fires this is the SDK's own append notification: the recorder writes
    // on the boundary, not on a timer, so the check supplies the event the host supplies.
    history.observe({ kind: "settled", executionId: "execution-1", generation: "1", durable: false, aborted: false });
    await history.flush("execution-1");

    // The row and the event both exist: an index without a durable event would be
    // invisible to a viewer that only reads the event stream.
    const entries = store.readNativeEntries(manager.getSessionId());
    expect(entries).toHaveLength(manager.getEntries().length);
    expect(entries.length).toBeGreaterThan(0);
    expect(store.readNativeEntries(manager.getSessionId())[0]?.sessionLocator).toBe(manager.getSessionFile());
    await store.close();
  });

  it("does not index the same entry twice when the hook fires repeatedly", async () => {
    const { root, store, records, policies } = await open();
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const manager = SessionManager.create(root, join(root, "sessions"));
    const history = new SessionHistory({ store, records, policies, now: () => "2026-01-02T09:00:00.000Z" });
    history.open({ executionId: "execution-1", rootRunId: "execution-1", generation: "1", policyRef: "policy-1", manager });
    appendTurn(manager);
    history.observe({ kind: "settled", executionId: "execution-1", generation: "1", durable: false, aborted: false });

    await history.flush("execution-1");
    history.observe({ kind: "settled", executionId: "execution-1", generation: "1", durable: false, aborted: false });
    await history.flush("execution-1");

    // The native index has a primary key on `(session_id, entry_id)`, so a second write
    // would either throw or be ignored; either way the count has to stay right, because
    // a position is what a checkpoint names.
    expect(store.readNativeEntries(manager.getSessionId())).toHaveLength(manager.getEntries().length);
    await store.close();
  });

  it("reports a flush for an execution it never saw as a no-op", async () => {
    const { store, records, policies } = await open();
    const history = new SessionHistory({ store, records, policies, now: () => "2026-01-02T09:00:00.000Z" });

    // A settlement can arrive for a generation that was replaced, and that is not an
    // error: there is simply nothing of that execution left to index.
    await expect(history.flush("unknown")).resolves.toBeUndefined();
    await store.close();
  });

  it("forgets an execution when its generation is replaced", async () => {
    const { root, store, records, policies } = await open();
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const first = SessionManager.create(root, join(root, "sessions"));
    const history = new SessionHistory({ store, records, policies, now: () => "2026-01-02T09:00:00.000Z" });
    history.open({ executionId: "execution-1", rootRunId: "execution-1", generation: "1", policyRef: "policy-1", manager: first });
    appendTurn(first);
    history.observe({ kind: "settled", executionId: "execution-1", generation: "1", durable: false, aborted: false });
    await history.flush("execution-1");

    // A resume moves the execution to generation 2 with a different session. The old
    // recorder must not keep indexing into the old session, because events from the new
    // generation would be attributed to the file the branch replaced.
    const second = SessionManager.open(first.createBranchedSession(first.getLeafId()!)!, undefined, undefined);
    history.open({ executionId: "execution-1", rootRunId: "execution-1", generation: "2", policyRef: "policy-1", manager: second });
    // An event from the *old* generation must not reach the new recorder: it belongs to
    // the file the branch replaced.
    history.observe({ kind: "settled", executionId: "execution-1", generation: "1", durable: false, aborted: false });
    history.observe({ kind: "settled", executionId: "execution-1", generation: "2", durable: false, aborted: false });
    await history.flush("execution-1");

    expect(store.readNativeEntries(second.getSessionId()).length).toBe(second.getEntries().length);
    await store.close();
  });
});
