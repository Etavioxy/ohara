/**
 * The composition root for native history indexing, in the host that serves.
 *
 * `docs/storage.md` §Events and native history: "Trajectory is stored as `events` and
 * `native_entries`… `native_entries` indexes their identities and parent relations…
 * A Trajectory read joins both by session and entry identity."
 *
 * The scenario kernel composes a `NativeHistoryRecorder` per actor and nothing else did,
 * so the serving host captured checkpoints with no indexed native position: a resume
 * could find no entry to branch from, and a trajectory read found no entries. This module
 * is the missing composition, and it is deliberately small — it owns one map and one
 * flush, and delegates everything else to the recorder that already exists.
 *
 * One recorder per execution, replaced when the generation moves: a recorder images one
 * session, and a resume's branch is a different session.
 */

import type { ControllableSession } from "../pi/session-host.js";
import type { ExecutionStore } from "../storage/execution-store.js";
import type { PolicyStore } from "../storage/policies.js";
import type { RecordService } from "../storage/records.js";
import { NativeHistoryRecorder } from "./native-history-recorder.js";
import type { NormalizedSessionEvent } from "../pi/session-events.js";

export interface SessionHistoryOptions {
  store: ExecutionStore;
  records: RecordService;
  policies: PolicyStore;
  now(): string;
}

export interface SessionHistoryRegistration {
  executionId: string;
  rootRunId: string;
  generation: string;
  policyRef: string;
  manager: ControllableSession["sessionManager"];
}

export class SessionHistory {
  readonly #options: SessionHistoryOptions;
  readonly #recorders = new Map<string, { generation: string; recorder: NativeHistoryRecorder }>();

  constructor(options: SessionHistoryOptions) {
    this.#options = options;
  }

  /**
   * Starts indexing an execution's session.
   *
   * A registration for a new generation replaces the previous recorder rather than
   * adding a second: two recorders on one execution id would fight over which session
   * the later events belong to.
   */
  open(registration: SessionHistoryRegistration): void {
    const recorder = new NativeHistoryRecorder({
      identity: {
        executionId: registration.executionId,
        rootRunId: registration.rootRunId,
        generation: registration.generation,
        policyRef: registration.policyRef,
      },
      manager: registration.manager,
      store: this.#options.store,
      records: this.#options.records,
      // The host user publishes what the host observed: a session entry is written by
      // the process that read it, not by the execution that produced it.
      authorizePublish: (policy) =>
        this.#options.policies.authorizes(policy, "host-user", registration.executionId, "write"),
      now: () => this.#options.now(),
    });
    this.#recorders.set(registration.executionId, { generation: registration.generation, recorder });
  }

  /** Feeds one normalized event to the recorder for its generation. */
  observe(event: NormalizedSessionEvent): void {
    const entry = this.#recorders.get(event.executionId);
    if (entry === undefined || entry.generation !== event.generation) return;
    entry.recorder.observe(event);
  }

  /**
   * Writes whatever the session has appended since the last flush.
   *
   * A flush for an execution this host never registered is a no-op: a settlement can
   * arrive for a generation that has already been replaced, and there is nothing left of
   * that session to index.
   */
  async flush(executionId: string): Promise<void> {
    const entry = this.#recorders.get(executionId);
    if (entry === undefined) return;
    await entry.recorder.flush();
  }

  /** Reports whether an execution's session is still being indexed. */
  isIndexing(executionId: string): boolean {
    return this.#recorders.has(executionId);
  }
}
