import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import { parseReference } from "../../../src/storage/reference.js";
import { NativeHistoryRecorder } from "../../../src/host/native-history-recorder.js";
import { afterEach, describe, expect, it } from "vitest";

/** Roots created by a fixture; a failed setup must not leak one. */
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const identity = { rootRunId: "run-1", executionId: "run-1", generation: "1", policyRef: "fixture-policy" };

describe("confirmed native history recording", () => {
  it("reconciles after dispatch and keeps distinct native entries, payloads and positions exactly once", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-native-recording-"));
    roots.push(root);
    const store = await ExecutionStore.open(root);
    try {
      store.recordExecution({ id: "run-1", rootRunId: "run-1", role: "main", activeGeneration: "1", state: "running", revision: 1 });
      const manager = SessionManager.create(root, join(root, "sessions"));
      const records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
      const recorder = new NativeHistoryRecorder({
        identity, manager, store, records, authorizePublish: () => true,
        now: () => "2026-01-02T09:00:00.000Z",
      });
      const first = fauxAssistantMessage("First confirmed answer.");
      const second = fauxAssistantMessage("A separate confirmed answer.");

      // Pi dispatches message_end before appending its ordinary message entry.
      recorder.observe({ ...identity, kind: "message_end", durable: false, message: first });
      const firstId = manager.appendMessage(first);
      recorder.observe({ ...identity, kind: "message_end", durable: false, message: second });
      const secondId = manager.appendMessage(second);
      await recorder.flush();
      recorder.observe({ ...identity, kind: "message_end", durable: false, message: second });
      await recorder.flush();

      expect(store.readNativeEntries(manager.getSessionId()).map((entry) => [entry.entryId, entry.position])).toEqual([
        [firstId, 0], [secondId, 1],
      ]);
      const events = store.readEvents("run-1", () => true);
      expect(events.map((event) => event.nativeEntryId)).toEqual([firstId, secondId]);
      const payloads = await Promise.all(events.map(async (event) => {
        const reference = parseReference(event.payloadRef!);
        const payload = await records.read(reference.id, reference.revision, () => true);
        return JSON.parse(payload!.toString("utf8"));
      }));
      expect(payloads).toEqual([
        expect.objectContaining({ id: firstId, message: expect.objectContaining({ content: [{ type: "text", text: "First confirmed answer." }] }) }),
        expect.objectContaining({ id: secondId, parentId: firstId, message: expect.objectContaining({ content: [{ type: "text", text: "A separate confirmed answer." }] }) }),
      ]);
    } finally {
      await store.close();
      if (!root.startsWith(join(tmpdir(), "ohara-native-recording-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  });
});
