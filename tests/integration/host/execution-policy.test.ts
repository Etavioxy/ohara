import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { CheckpointService } from "../../../src/run/checkpoints.js";
import { RunObservationReader } from "../../../src/host/run-observation-reader.js";
import { ensureExecutionPolicy, executionOfPolicy } from "../../../src/host/execution-policy.js";

/**
 * The policy a record is published under has to be one a reader can resolve.
 *
 * A record names its policy, and the reader authorizes by resolving that policy
 * against the execution the record belongs to. A policy that is never published
 * resolves to nothing, so every read under it is denied — and a denied read is
 * indistinguishable from a record that does not exist. The host therefore has
 * to publish the execution's policy before anything is written under it.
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

/** The reader the host builds, with the policy resolution the host uses. */
function readerFor(store: ExecutionStore, policies: PolicyStore): RunObservationReader {
  return new RunObservationReader({
    store,
    authorizeExecution: (_principal, id) => store.readExecution(id) !== undefined,
    // The resource is the execution the policy governs, not the run: a policy
    // granted on one execution does not authorize another's records.
    authorizeRecord: (principal, policy) => {
      const owner = executionOfPolicy(policy);
      return owner !== undefined && policies.authorizes(policy, principal, owner, "read");
    },
    activeEntryIdsOf: () => undefined,
  });
}

/** Captures and publishes one checkpoint through the ordinary service. */
async function publishCheckpoint(
  store: ExecutionStore, records: RecordService, policies: PolicyStore,
): Promise<string> {
  const checkpoints = new CheckpointService({
    store, records,
    policyOfExecution: (executionId) => ensureExecutionPolicy(policies, executionId),
  });
  const captured = checkpoints.capture({
    runId: "execution-1",
    generation: "1",
    sessionPositions: [],
    continuationRef: "ohara://context/execution-1?revision=1",
    memoryVersionRef: "ohara://memory_revision/current?revision=1",
    configurationRef: "ohara://configuration/runtime?revision=1",
    pendingActionRefs: [],
  });
  await checkpoints.publish(captured, () => true);
  return captured.checkpointId;
}

describe("a published checkpoint is readable through the policy that governs it", () => {
  it("reports the checkpoint resumable rather than denying the read", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    try {
      const records = new RecordService(store, new ContentObjectStore(join(dir, "objects")));
      const policies = new PolicyStore(store);
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "stopped", revision: 2,
      });

      const checkpointId = await publishCheckpoint(store, records, policies);
      const snapshot = readerFor(store, policies).snapshot("host-user", "execution-1");

      expect(snapshot?.checkpoints).toEqual([
        { id: checkpointId, executionId: "execution-1", resumable: true, positionRef: expect.any(String) },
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
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "stopped", revision: 2,
      });

      // Published under a policy the host never registered: the checkpoint
      // service falls back to a literal, which no reader can resolve.
      const checkpoints = new CheckpointService({ store, records });
      const captured = checkpoints.capture({
        runId: "execution-1",
        generation: "1",
        sessionPositions: [],
        continuationRef: "ohara://context/execution-1?revision=1",
        memoryVersionRef: "ohara://memory_revision/current?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
        pendingActionRefs: [],
      });
      await checkpoints.publish(captured, () => true);

      expect(readerFor(store, policies).snapshot("host-user", "execution-1")?.checkpoints).toEqual([
        { id: captured.checkpointId, executionId: "execution-1", resumable: false, positionRef: expect.any(String) },
      ]);
    } finally {
      await store.close();
    }
  });
});
