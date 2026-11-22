import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { buildCheckpointService } from "../../../src/host/checkpoint-composition.js";
import { assistantMessage, userMessage } from "../../support/session-messages.js";

const roots: string[] = [];

async function open() {
  const root = await mkdtemp(join(tmpdir(), "ohara-checkpoint-composition-"));
  roots.push(root);
  const store = await ExecutionStore.open(root);
  return {
    root,
    store,
    records: new RecordService(store, new ContentObjectStore(join(root, "objects"))),
    policies: new PolicyStore(store),
  };
}

/** Publishes the three records a resumable checkpoint names. */
async function publishReferenced(
  store: ExecutionStore,
  records: RecordService,
): Promise<void> {
  // The id is the path of the reference, not the whole reference: `parseReference` reads
  // the kind from the host and the id from the path, so `ohara://context/run` names record
  // `run` of kind `context`.
  for (const [id, kind] of [
    ["run", "context"],
    ["current", "memory_revision"],
  ] as const) {
    await records.publish(
      { id, revision: "1", kind, content: "{}", policyRef: "checkpoint-policy", recordedAt: "2026-01-02T09:00:00.000Z" },
      () => true,
    );
  }
  // A configuration revision is read from its own table rather than from `records`.
  store.recordConfiguration({ id: "runtime", revision: "1", kind: "runtime", payloadRef: "ohara://configuration/runtime?revision=1" });
}

/** The descriptor of the whole file, which is what a leaf checkpoint records. */
async function describePrefix(
  file: string,
  entryId: string,
  sessionId: string,
): Promise<{ sessionId: string; entryId: string; bytes: number; sha256: string }> {
  const { createHash } = await import("node:crypto");
  const { readFile } = await import("node:fs/promises");
  const contents = await readFile(file);
  return { sessionId, entryId, bytes: contents.byteLength, sha256: createHash("sha256").update(contents).digest("hex") };
}

/**
 * Publishes a native prefix descriptor and answers with the reference that names it.
 *
 * The id is `sessionId/entryId` because that is what `buildSnapshotPublisher` writes and what
 * the resolver reads back; a fixture that chose another id would publish a descriptor the
 * checkpoint then fails to resolve.
 */
async function publishSnapshotDescriptor(
  store: ExecutionStore,
  records: RecordService,
  descriptor: { sessionId: string; entryId: string; bytes: number; sha256: string },
): Promise<string> {
  const id = `${descriptor.sessionId}/${descriptor.entryId}`;
  await records.publish(
    {
      id,
      revision: "1",
      kind: "session_entry",
      content: JSON.stringify(descriptor),
      policyRef: "checkpoint-policy",
      recordedAt: "2026-01-02T09:00:00.000Z",
    },
    () => true,
  );
  void store;
  return `ohara://session_entry/${id}?revision=1`;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * The service the host serves with is built here, and this check resumes *through it*.
 *
 * The defect this exists for: the composition lived inline in the CLI entry and omitted
 * `constructBranch`, so every real resume died on the service's own guard while each unit
 * check — supplying its own constructor — stayed green. A composition no check constructs
 * is a composition nothing verifies.
 */
describe("the host's checkpoint composition", () => {
  it("can materialise a branch, so a resume reaches the session rather than the guard", async () => {
    const { root, store, records, policies } = await open();
    const sessions = join(root, "sessions");
    const manager = SessionManager.create(root, sessions);
    manager.appendMessage(userMessage("first"));
    manager.appendMessage(assistantMessage("second"));
    const leafId = manager.getLeafId()!;
    const sessionId = manager.getSessionId();
    const file = manager.getSessionFile()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId,
        entryId: entry.id,
        position,
        sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }

    // The references a checkpoint names have to resolve for it to be resumable, and they
    // resolve only when the store holds a record of that kind: publishing them is the
    // honest way to build the fixture, rather than a resolver that answers yes.
    await publishReferenced(store, records);
    // The position's `snapshotRef` is one of those references, and it describes the prefix a
    // resume materializes: `docs/run-lifecycle.md` §Checkpoints makes it "an immutable
    // descriptor of the source session, complete-entry byte length and prefix hash". It is
    // published from the file so the composition can verify it rather than trust it.
    const descriptor = await describePrefix(file, leafId, sessionId);
    const snapshotRef = await publishSnapshotDescriptor(store, records, descriptor);
    const checkpoints = buildCheckpointService({
      store,
      records,
      policies,
      // The host's own live-session lookup; here it is the session that was just written.
      liveSessionManager: (id) => (id === sessionId ? manager : undefined),
    });
    const captured = checkpoints.capture({
      kind: "continuation",
      runId: "execution-1",
      generation: "1",
      sessionPositions: [{
        executionId: "execution-1",
        sessionId,
        observedEntryId: leafId,
        resumeEntryId: leafId,
        snapshotRef,
      }],
      // A reference without its revision does not parse, and an unparseable reference is
      // unresolved: the checkpoint is then honestly non-resumable.
      continuationRef: "ohara://context/run?revision=1",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    // A real branch file, not a fabricated path: the resume reaches the SDK rather than
    // the guard that says no constructor is configured.
    const resumed = await checkpoints.resume({
      checkpointId: captured.checkpointId,
      expectedRevision: 1,
      currentRevision: 1,
      authorize: () => true,
      stopGeneration: () => undefined,
      startGeneration: () => undefined,
    });
    expect(resumed.branchSessionPath).not.toBe(file);
    expect(SessionManager.open(resumed.branchSessionPath!).getEntries().map((entry) => entry.id)).toContain(leafId);
    await store.close();
  });

  it("answers an unresolvable reference honestly rather than optimistically", async () => {
    const { root, store, records, policies } = await open();
    // The prefix verifier is bound to a live session, and this check is about the
    // reference resolver rather than about the file, so the session is registered.
    const planted = SessionManager.create(join(root, "unused"), join(root, "sessions"));
    planted.appendMessage(userMessage("one"));
    const leaf = planted.getLeafId()!;
    const plantedFile = planted.getSessionFile()!;
    for (const [position, entry] of planted.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId: planted.getSessionId(), entryId: entry.id, position,
        sessionLocator: plantedFile,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const checkpoints = buildCheckpointService({
      store,
      records,
      policies,
      liveSessionManager: (id) => (id === planted.getSessionId() ? planted : undefined),
    });
    const captured = checkpoints.capture({
      kind: "continuation",
      runId: "execution-1",
      generation: "1",
      sessionPositions: [{
        executionId: "execution-1",
        sessionId: planted.getSessionId(),
        observedEntryId: leaf,
        resumeEntryId: leaf,
        snapshotRef: `ohara://session_entry/${planted.getSessionId()}/${leaf}?revision=1`,
      }],
      // Nothing publishes this record, so the reference does not resolve.
      continuationRef: "ohara://context/nothing?revision=1",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      pendingActionRefs: [],
    });

    // The resolver is real rather than optimistic: a checkpoint whose continuation was
    // never published is not resumable, and saying otherwise would start a generation from
    // state that does not exist.
    expect(captured.resumable).toBe(false);
    await expect(checkpoints.resume({
        checkpointId: captured.checkpointId,
        expectedRevision: 1,
        currentRevision: 1,
        authorize: () => true,
        stopGeneration: () => undefined,
        startGeneration: () => undefined,
      }),).rejects.toThrow();
    await store.close();
  });
});

/**
 * `docs/run-lifecycle.md` §Checkpoints: "An entry with a tool call still awaiting a result is
 * not a resumable model-context leaf." The rule was an option with no production value, so
 * the service's own guard compared against `undefined` and passed: a checkpoint captured
 * mid-call reported itself resumable.
 */
describe("a checkpoint taken mid-tool-call", () => {
  it("refuses the position rather than publishing it", async () => {
    const { root, store, records, policies } = await open();
    const manager = SessionManager.create(root, join(root, "sessions"));
    manager.appendMessage(userMessage("run the thing"));
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }],
      api: "openai-completions",
      provider: "stub",
      model: "stub",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse",
      timestamp: 1_760_000_000_000,
    });
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId: manager.getSessionId(), entryId: entry.id, position,
        sessionLocator: manager.getSessionFile()!,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    await publishReferenced(store, records);
    const checkpoints = buildCheckpointService({
      store,
      records,
      policies,
      liveSessionManager: (id) => (id === manager.getSessionId() ? manager : undefined),
    });

    // The capture is refused: the resume would start a context whose tool call has no result.
    expect(() =>
      checkpoints.capture({
        kind: "continuation",
        runId: "execution-1",
        generation: "1",
        sessionPositions: [{
          executionId: "execution-1",
          sessionId: manager.getSessionId(),
          observedEntryId: leafId,
          resumeEntryId: leafId,
          snapshotRef: "ohara://context/run?revision=1",
        }],
        continuationRef: "ohara://context/run?revision=1",
        memoryVersionRef: "ohara://memory_revision/current?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
        pendingActionRefs: [],
      }),
    ).toThrow(/resumable model-context leaf/);
    await store.close();
  });
});
