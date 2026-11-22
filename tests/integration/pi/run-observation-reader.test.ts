import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { NativeHistoryRecorder } from "../../../src/host/native-history-recorder.js";
import { RunObservationReader } from "../../../src/host/run-observation-reader.js";
import { afterEach, describe, expect, it } from "vitest";

/** Roots created by a fixture; a failed setup must not leak one. */
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const epoch = "2026-01-02T09:00:00.000Z";

describe("authorized run observation facts", () => {
  it("reads actual child relationships and confirmed native references while excluding a denied child", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-run-observation-"));
    roots.push(root);
    const store = await ExecutionStore.open(root);
    try {
      // The start facts are what an unnamed session is displayed by; they are carried on the
      // snapshot, which is a third path a row becomes what a client sees.
      store.recordExecution({
        id: "root", rootRunId: "root", role: "main", activeGeneration: "1", state: "waiting", revision: 2,
        startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Map the parser",
      });
      for (const id of ["child", "denied-child"]) {
        store.recordExecution({ id, rootRunId: "root", parentId: "root", role: "child", activeGeneration: "1", state: "running", revision: 1 });
      }
      const manager = SessionManager.create(root, join(root, "sessions"));
      store.recordGeneration({
        executionId: "child", generation: "1", sessionId: manager.getSessionId(), scopeRef: "read-only",
        configurationRef: "fixture-configuration", readPolicies: ["fixture-policy"], state: "running",
      });
      const recorder = new NativeHistoryRecorder({
        identity: { rootRunId: "root", executionId: "child", generation: "1", policyRef: "fixture-policy" },
        manager, store, records: new RecordService(store, new ContentObjectStore(join(root, "objects"))),
        authorizePublish: () => true, now: () => epoch,
      });
      const message = fauxAssistantMessage("A confirmed child finding.");
      recorder.observe({ executionId: "child", generation: "1", kind: "message_end", durable: false, message });
      manager.appendMessage(message);
      await recorder.flush();
      const reader = new RunObservationReader({
        store,
        authorizeExecution: (principal, id) => principal === "reader" && id !== "denied-child",
        authorizeRecord: (_principal, policy) => policy === "fixture-policy",
        activeEntryIdsOf: (sessionId) => sessionId === manager.getSessionId() ? manager.getBranch().map((entry) => entry.id) : undefined,
      });

      const snapshot = reader.snapshot("reader", "root");
      expect(snapshot?.executions).toEqual([
        { id: "root", role: "main", generation: "1", state: "waiting", revision: 2, activeEntryRefs: [],
          startedAt: "2026-01-02T09:00:00.000Z", firstTaskSummary: "Map the parser" },
        { id: "child", parentId: "root", role: "child", generation: "1", state: "running", revision: 1,
          activeEntryRefs: [store.readEvents("child", () => true)[0]!.payloadRef] },
      ]);
      expect(reader.snapshot("stranger", "root")).toBeUndefined();
    } finally {
      await store.close();
      if (!root.startsWith(join(tmpdir(), "ohara-run-observation-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  });
});
