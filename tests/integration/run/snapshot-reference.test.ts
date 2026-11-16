import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { buildCheckpointService, buildSnapshotPublisher } from "../../../src/host/checkpoint-composition.js";
import { captureCheckpoint } from "../../../src/run/checkpoint-capture.js";
import { assistantMessage, userMessage } from "../../support/session-messages.js";

const roots: string[] = [];

async function open() {
  const root = await mkdtemp(join(tmpdir(), "ohara-snapshot-ref-"));
  roots.push(root);
  const store = await ExecutionStore.open(root);
  const records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
  const policies = new PolicyStore(store);
  policies.publish({
    id: "policy-1",
    inheritedRefs: [],
    grants: [{ principalId: "host-user", resourceId: "execution-1", actions: ["read", "write"] }],
  });
  return { root, store, records, policies };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/run-lifecycle.md` §Checkpoints: "`snapshotRef` resolves an immutable descriptor of
 * the source session, complete-entry byte length and prefix hash."
 *
 * The capture used to compose the reference itself —
 * `ohara://session_entry/<session>/<entry>?revision=<session>:<entry>` — which parses, names
 * nothing, and reports no byte length or hash. A resolver that does not return `undefined`
 * then makes the checkpoint look resumable, so the gap was invisible: the contract's own
 * check ("references resolve") passed against a reference nothing published.
 */
describe("the native prefix a checkpoint names", () => {
  it("publishes a descriptor carrying the byte length and hash of the complete prefix", async () => {
    const { root, store, records, policies } = await open();
    const manager = SessionManager.create(root, join(root, "sessions"));
    manager.appendMessage(userMessage("first"));
    manager.appendMessage(assistantMessage("second"));
    await publishReferenced(store, records);

    const publishSnapshot = buildSnapshotPublisher({
      records,
      policyOfExecution: () => "policy-1",
      now: () => "2026-01-02T09:00:00.000Z",
    });
    const checkpoints = buildCheckpointService({
      store,
      records,
      policies,
      liveSessionManager: (id) => (id === manager.getSessionId() ? manager : undefined),
    });
    const captured = await captureCheckpoint({
      checkpoints,
      manager,
      // The host's own publisher, so the check exercises the composition rather than a
      // local stand-in for it.
      publishSnapshot: (descriptor) => publishSnapshot("execution-1", descriptor),
      runId: "execution-1",
      generation: "1",
      continuationRef: "ohara://context/run?revision=1",
      memoryVersionRef: "ohara://memory_revision/current?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
    });

    const position = captured.sessionPositions[0]!;
    // A real reference: the kind the parser knows, and one the store holds.
    const { parseReference } = await import("../../../src/storage/reference.js");
    const parsed = parseReference(position.snapshotRef);
    const record = store.readRecord(parsed.id, parsed.revision, () => true);
    expect(record).toBeDefined();
    expect(record!.kind).toBe("session_entry");

    // The descriptor says what the contract asks it to say, and its numbers describe the
    // file on disk rather than being copied from the reference.
    const descriptor = JSON.parse(
      (await new ContentObjectStore(join(root, "objects")).read(record!.sha256)).toString("utf8"),
    ) as { sessionId: string; entryId: string; bytes: number; sha256: string };
    expect(descriptor.sessionId).toBe(manager.getSessionId());
    expect(descriptor.entryId).toBe(position.observedEntryId);
    expect(descriptor.bytes).toBeGreaterThan(0);
    expect(descriptor.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(captured.resumable).toBe(true);
    await store.close();
  });
});

async function publishReferenced(store: ExecutionStore, records: RecordService): Promise<void> {
  // The checkpoint row names an execution, so the execution has to exist first: the
  // foreign key is the schema saying a checkpoint belongs to something.
  store.recordExecution({
    id: "execution-1", rootRunId: "execution-1", role: "main",
    activeGeneration: "1", state: "running", revision: 1,
  });
  for (const [id, kind] of [["run", "context"], ["current", "memory_revision"]] as const) {
    await records.publish(
      { id, revision: "1", kind, content: "{}", policyRef: "policy-1", recordedAt: "2026-01-02T09:00:00.000Z" },
      () => true,
    );
  }
  store.recordConfiguration({ id: "runtime", revision: "1", kind: "runtime", payloadRef: "ohara://configuration/runtime?revision=1" });
}
