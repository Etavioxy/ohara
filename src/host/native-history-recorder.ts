import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { NormalizedSessionEvent } from "../pi/session-events.js";
import type { ExecutionStore } from "../storage/execution-store.js";
import type { RecordService } from "../storage/records.js";
import { formatReference } from "../storage/reference.js";

export interface NativeHistoryRecorderOptions {
  identity: { rootRunId: string; executionId: string; generation: string; policyRef: string };
  manager: SessionManager;
  store: ExecutionStore;
  records: RecordService;
  authorizePublish(policyRef: string): boolean;
  now(): string;
}

export class NativeHistoryRecordingError extends Error {
  readonly code = "native_history_recording_failed";
  constructor() {
    super("The host could not confirm native history recording.");
    this.name = "NativeHistoryRecordingError";
  }
}

/** Confirms native history after SDK listeners return, never by guessing the current leaf. */
export class NativeHistoryRecorder {
  readonly #options: NativeHistoryRecorderOptions;
  #tail: Promise<void> = Promise.resolve();
  #queued = false;
  #failed = false;

  constructor(options: NativeHistoryRecorderOptions) {
    this.#options = { ...options, identity: { ...options.identity } };
  }

  observe(event: NormalizedSessionEvent): void {
    const { identity } = this.#options;
    if (event.executionId !== identity.executionId || event.generation !== identity.generation) return;
    if (event.kind !== "message_end" && event.kind !== "entry_appended" && event.kind !== "settled") return;
    if (this.#queued || this.#failed) return;
    this.#queued = true;
    this.#tail = this.#tail.then(async () => {
      this.#queued = false;
      if (!this.#failed) await this.#reconcile();
    }).catch(() => { this.#failed = true; });
  }

  /**
   * Writes everything the session holds, whether or not an event announced it.
   *
   * `observe` only queues a write for the events that are persistence boundaries, so an
   * entry appended between two of them is not indexed until the next one arrives — and a
   * checkpoint captured in that window names a position with no row behind it. `flush` is
   * therefore a write of its own rather than a wait for the queued one: the caller is about
   * to publish a position and needs the index to be current, not caught up to the last
   * event.
   */
  async flush(): Promise<void> {
    await this.#tail;
    if (this.#failed) throw new NativeHistoryRecordingError();
    await this.#reconcile();
  }

  async #reconcile(): Promise<void> {
    const { identity, manager, store, records, authorizePublish, now } = this.#options;
    const sessionId = manager.getSessionId();
    const sessionLocator = manager.getSessionFile();
    if (sessionLocator === undefined) throw new NativeHistoryRecordingError();
    const known = new Set(store.readNativeEntries(sessionId).map((entry) => entry.entryId));
    const entries = manager.getEntries();
    for (const [position, entry] of entries.entries()) {
      if (known.has(entry.id)) continue;
      const id = `${sessionId}:${entry.id}`;
      const recordedAt = now();
      await records.publish({
        id, revision: "1", kind: "session_entry", content: JSON.stringify(entry),
        policyRef: identity.policyRef, producerId: identity.executionId, recordedAt,
      }, authorizePublish);
      const payloadRef = formatReference({ kind: "session_entry", id, revision: "1" });
      store.transaction(() => {
        store.recordNativeEntry({
          sessionId, entryId: entry.id, position, sessionLocator,
          ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
        });
        store.appendEvent({
          ...identity, kind: "native_entry", payloadRef,
          nativeSessionId: sessionId, nativeEntryId: entry.id,
          sourceKey: `native:${sessionId}:${entry.id}`, recordedAt,
        });
      });
      known.add(entry.id);
    }
  }
}
