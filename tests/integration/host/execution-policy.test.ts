import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { CheckpointService } from "../../../src/run/checkpoints.js";
import { ensureExecutionPolicy, authorizesReference } from "../../../src/host/execution-policy.js";
import { buildHostObservationReader } from "../../../src/host/host-observation-reader.js";

/**
 * The policy a record is published under has to be one a reader can resolve.
 *
 * A record names its policy, and the reader authorizes by resolving that policy
 * against the execution the record belongs to. A policy that is never published
 * resolves to nothing, so every read under it is denied — and a denied read is
 * indistinguishable from a record that does not exist. The host therefore has
 * to publish the execution's policy before anything is written under it.
 *
 * The reader is the host's own composition, not a copy of it: a test that
 * re-declared the wiring would keep passing after the wiring was changed.
 */

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-execution-policy-"));
  roots.push(dir);
  return dir;
}

/** The reader the host serves, built by the host's own composition. */
function readerFor(store: ExecutionStore, policies: PolicyStore, checkpoints?: CheckpointService) {
  return buildHostObservationReader({
    store, policies, activeEntryIdsOf: () => undefined,
    ...(checkpoints === undefined ? {} : { isResumable: (id: string) => checkpoints.isResumable(id) }),
  });
}

/**
 * Captures and publishes one checkpoint through the ordinary service.
 *
 * The service is given the resolvers a real host gives it, so the checkpoint it
 * captures is genuinely resumable: a capture without them records
 * `resumable: false`, and a test that asserted `true` against it would be
 * asserting a fact the service never established.
 */
async function publishCheckpoint(
  store: ExecutionStore, records: RecordService, policies: PolicyStore, executionId: string,
): Promise<{ checkpointId: string; checkpoints: CheckpointService }> {
  const checkpoints = new CheckpointService({
    store, records,
    policyOfExecution: (id) => ensureExecutionPolicy(policies, id),
    resolveReference: () => "resolved",
    pendingEffectsReconciled: () => true,
  });
  const captured = checkpoints.capture({
    kind: "continuation" as const,
    runId: executionId,
    generation: "1",
    sessionPositions: [],
    continuationRef: `ohara://context/${executionId}?revision=1`,
    memoryVersionRef: "ohara://memory_revision/current?revision=1",
    configurationRef: "ohara://configuration/runtime?revision=1",
    pendingActionRefs: [],
  });
  await checkpoints.publish(captured, () => true);
  return { checkpointId: captured.checkpointId, checkpoints };
}

describe("a published checkpoint is readable through the policy that governs it", () => {
  it("reports a child execution's checkpoint resumable rather than denying the read", async () => {
    // The child is the case that matters: for the root, the run identity and the
    // execution identity are the same value, so an authorizer that used the run
    // as the resource would still pass. Only a child distinguishes them.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
      const policies = new PolicyStore(store);
      store.recordExecution({
        id: "root", rootRunId: "root", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordExecution({
        id: "child", rootRunId: "root", parentId: "root", role: "child",
        activeGeneration: "1", state: "stopped", revision: 2,
      });

      const { checkpointId, checkpoints } = await publishCheckpoint(store, records, policies, "child");
      const snapshot = readerFor(store, policies, checkpoints).snapshot("host-user", "root");

      expect(snapshot?.checkpoints).toEqual([
        { id: checkpointId, executionId: "child", resumable: true, positionRef: expect.any(String) },
      ]);
    } finally {
      await store.close();
    }
  });

  it("reports a readable checkpoint that cannot be resumed as not resumable", async () => {
    // Readable and resumable are different facts. A checkpoint whose references
    // no longer resolve is still a readable record, but `resume` refuses it, so
    // reporting readability as resumability would enable a control that fails.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
      const policies = new PolicyStore(store);
      store.recordExecution({
        id: "root", rootRunId: "root", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordExecution({
        id: "child", rootRunId: "root", parentId: "root", role: "child",
        activeGeneration: "1", state: "stopped", revision: 2,
      });

      // Captured without the resolvers, so the service records it as not
      // resumable while the record itself is published and readable.
      const checkpoints = new CheckpointService({
        store, records,
        policyOfExecution: (id) => ensureExecutionPolicy(policies, id),
      });
      const captured = checkpoints.capture({
        kind: "continuation" as const,
        runId: "child",
        generation: "1",
        sessionPositions: [],
        continuationRef: "ohara://context/child?revision=1",
        memoryVersionRef: "ohara://memory_revision/current?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
        pendingActionRefs: [],
      });
      await checkpoints.publish(captured, () => true);

      const snapshot = readerFor(store, policies, checkpoints).snapshot("host-user", "root");

      // The record is readable — the policy resolves — but the checkpoint is not
      // resumable, and the snapshot says so.
      expect(snapshot?.checkpoints).toEqual([
        { id: captured.checkpointId, executionId: "child", resumable: false, positionRef: expect.any(String) },
      ]);
    } finally {
      await store.close();
    }
  });

  it("denies a record whose policy this host never published", async () => {
    // The other half of the same rule: an unresolvable policy is a denial, not
    // a pass. Without this the first check would pass for the wrong reason.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
      const policies = new PolicyStore(store);
      store.recordExecution({
        id: "root", rootRunId: "root", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      store.recordExecution({
        id: "child", rootRunId: "root", parentId: "root", role: "child",
        activeGeneration: "1", state: "stopped", revision: 2,
      });

      // Published under a policy the host never registered: the checkpoint
      // service falls back to a literal, which no reader can resolve.
      const checkpoints = new CheckpointService({ store, records });
      const captured = checkpoints.capture({
        kind: "continuation" as const,
        runId: "child",
        generation: "1",
        sessionPositions: [],
        continuationRef: "ohara://context/child?revision=1",
        memoryVersionRef: "ohara://memory_revision/current?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
        pendingActionRefs: [],
      });
      await checkpoints.publish(captured, () => true);

      expect(readerFor(store, policies).snapshot("host-user", "root")?.checkpoints).toEqual([
        { id: captured.checkpointId, executionId: "child", resumable: false, positionRef: expect.any(String) },
      ]);
    } finally {
      await store.close();
    }
  });
});

/**
 * `docs/rlm-runtime.md` §Agent Messaging: "The host authenticates both endpoints
 * and verifies content provenance against recipient access; content derived from
 * restricted material inherits its restriction. Unknown provenance is rejected
 * rather than treated as public."
 *
 * The three answers have to stay distinct: a reference that names no record is
 * unknown, not readable, and a record whose policy grants nothing is refused
 * rather than reported as missing.
 */
describe("authorizesReference", () => {
  async function published(dir: string, executionId: string) {
    const store = await ExecutionStore.open(dir);
    const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
    const policies = new PolicyStore(store);
    store.recordExecution({
      id: executionId, rootRunId: executionId, role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    const policyRef = ensureExecutionPolicy(policies, executionId);
    await records.publish(
      {
        id: "material-1", revision: "1", kind: "material",
        content: "the route is guarded", policyRef, recordedAt: "2026-01-01T00:00:00.000Z",
      },
      () => true,
    );
    return { store, policies };
  }

  it("grants a reference whose record the principal may read", async () => {
    const dir = await root();
    const { store, policies } = await published(dir, "execution-1");
    try {
      expect(authorizesReference(store, policies, "host-user", "ohara://material/material-1?revision=1")).toBe(true);
    } finally {
      await store.close();
    }
  });

  it("refuses a reference whose record the principal may not read", async () => {
    const dir = await root();
    const { store, policies } = await published(dir, "execution-1");
    try {
      // A different principal holds no grant under this execution's policy.
      expect(authorizesReference(store, policies, "someone-else", "ohara://material/material-1?revision=1")).toBe(
        false,
      );
    } finally {
      await store.close();
    }
  });

  it("reports a reference that names no record as unknown rather than readable", async () => {
    const dir = await root();
    const { store, policies } = await published(dir, "execution-1");
    try {
      // `undefined`, not `false`: unknown provenance is rejected by a different
      // rule than a denied one, and collapsing them would make a typo look like
      // a revocation.
      expect(authorizesReference(store, policies, "host-user", "ohara://material/missing?revision=1")).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("reports a reference that does not parse as unknown", async () => {
    const dir = await root();
    const { store, policies } = await published(dir, "execution-1");
    try {
      expect(authorizesReference(store, policies, "host-user", "not a reference")).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("refuses a record whose policy this host never published", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
      const policies = new PolicyStore(store);
      // Published under a policy reference no policy row backs: the record
      // exists, so this is a denial rather than unknown provenance.
      await records.publish(
        {
          id: "material-2", revision: "1", kind: "material",
          content: "unbacked", policyRef: "ohara://policy/execution/absent", recordedAt: "2026-01-01T00:00:00.000Z",
        },
        () => true,
      );

      expect(authorizesReference(store, policies, "host-user", "ohara://material/material-2?revision=1")).toBe(false);
    } finally {
      await store.close();
    }
  });
});
