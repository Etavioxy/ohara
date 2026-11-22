/**
 * The projection store.
 *
 * `apply` is the only entry point through which a frame changes what the
 * workspace shows. It is total over `ServerFrame`: a well-formed frame never
 * throws, and a frame that cannot be applied returns `ignored` with a reason.
 *
 * A `delta` frame updates `deltas` without advancing `cursor` or
 * `confirmedRevision`, because a text stream is transient. `reset_required`
 * clears the durable projection and reattaches without a cursor; it does not
 * change the connection state to `offline`.
 */

import type { ServerFrame } from "./observation-socket.js";

export type ExecutionState =
  | "ready"
  | "running"
  | "waiting"
  | "stopping"
  | "stopped"
  | "completed"
  | "failed"
  | "interrupted";

/**
 * The states no further work follows from.
 *
 * One set within this package, shared by everything that asks "is this execution
 * finished?": the control bar deciding whether a stop can act, and the pending
 * list deciding whether an answer settles an action. Two lists here, one state
 * apart, is how an interrupted run ends up controllable and a settled request
 * stays pending.
 *
 * `src/run/control.ts` keeps its own copy on purpose: the application reaches the
 * host over HTTP and does not import host source, so the two copies are the price
 * of that boundary. It states the same members, and a host that grew a state would
 * have to grow it in both.
 */
export const TERMINAL_EXECUTION_STATES: ReadonlySet<ExecutionState> = new Set([
  "stopped", "completed", "failed", "interrupted",
]);

export type ExecutionRole = "main" | "child" | "fork";

export interface ExecutionRow {
  id: string;
  role: ExecutionRole;
  parentId?: string;
  generation: string;
  state: ExecutionState;
  revision: number;
  stopReason?: string;
  /**
   * What an unnamed session is displayed by, when the host reported it.
   *
   * `docs/storage.md` §Database relations holds these as storage facts and
   * `docs/run-lifecycle.md` §Session naming and archive displays sessions by them. They arrive on
   * the execution frame, so a row projected from a host that predates the columns has neither.
   */
  startedAt?: string;
  firstTaskSummary?: string;
}

export interface CheckpointRow {
  id: string;
  executionId: string;
  resumable: boolean;
  positionRef: string;
}

export interface NativeEntryRow {
  entryRef: string;
  sessionId: string;
  parentEntryRef?: string;
  position: number;
}

/**
 * A refusal the host reported for this run.
 *
 * A refusal is not a connection failure and not an empty projection: the run is
 * unavailable to this principal, so the view says so instead of showing a run
 * that appears to have produced nothing.
 */
export interface ObservationRefusal {
  code: string;
  message: string;
}

export interface ProjectionState {
  connection: "connecting" | "live" | "reconnecting" | "offline";
  runId?: string;
  cursor?: string;
  /** The refusal the host reported, cleared by a later accepted attachment. */
  unavailable?: ObservationRefusal;
  /**
   * The last request the host refused, until the projection moves on.
   *
   * A refusal is a result: the reader asked for one thing and the host answered
   * that it will not happen. Reporting it as a connection fact would misdescribe
   * it, and dropping it would leave the reader's action looking as though it had
   * taken effect.
   */
  refusedRequest?: ObservationRefusal & { requestId: string };
  executions: ReadonlyMap<string, ExecutionRow>;
  checkpoints: ReadonlyMap<string, CheckpointRow>;
  /**
   * The published presentations the run produced, newest last.
   *
   * The snapshot names them so a client can open one without a second query;
   * dropping them would leave the reference the reader needs behind an extra
   * round trip the contract does not require.
   */
  presentationRefs: readonly string[];
  /**
   * The usage records the run published, newest last.
   *
   * `docs/host-connection-protocol.md` §WorkspaceEvent carries `usage` beside
   * `checkpoint`, `invocation` and `presentation`: a usage record is a published
   * reference, not an inline count. Keeping the references is what lets the meter
   * distinguish "the host reported usage" from "no usage was reported", which the
   * contract requires — `docs/views/run-workspace.md` §Usage Meter: "Missing usage is
   * unknown, not zero." An empty list is not a total of zero; it is a run that
   * published nothing to total.
   */
  usageRefs: readonly string[];
  entries: ReadonlyMap<string, NativeEntryRow>;
  deltas: ReadonlyMap<string, string>;
  confirmedRevision: number;
}

export type ProjectionOutcome =
  | { kind: "applied"; advanced: boolean }
  | { kind: "reset_required" }
  | { kind: "refused"; code: string }
  /**
   * The host refused one request, not the attachment.
   *
   * A refused selection names the request it answers, and selection never
   * changes the subscription, so the durable projection stays exactly as it was.
   */
  | { kind: "request_refused"; code: string }
  | {
      kind: "ignored";
      reason: "stale_revision" | "unknown_run" | "malformed_frame" | "frame_rejected";
    };

export interface ProjectionStore {
  apply(frame: ServerFrame): ProjectionOutcome;
  state(): ProjectionState;
  subscribe(listener: (state: ProjectionState) => void): () => void;
}

export function emptyProjectionState(): ProjectionState {
  return {
    connection: "connecting",
    executions: new Map(),
    checkpoints: new Map(),
    entries: new Map(),
    deltas: new Map(),
    presentationRefs: [],
    usageRefs: [],
    confirmedRevision: 0,
  };
}

export class InMemoryProjectionStore implements ProjectionStore {
  #state: ProjectionState = emptyProjectionState();
  readonly #listeners = new Set<(state: ProjectionState) => void>();

  state(): ProjectionState {
    return this.#state;
  }

  subscribe(listener: (state: ProjectionState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  apply(frame: ServerFrame): ProjectionOutcome {
    switch (frame.type) {
      case "snapshot":
        return this.#applySnapshot(frame);
      case "event":
        return this.#applyEvent(frame);
      case "delta":
        return this.#applyDelta(frame);
      case "caught_up":
        return this.#applyCaughtUp(frame);
      case "reset_required":
        return this.#applyReset(frame);
      case "authenticated":
        return { kind: "applied", advanced: false };
      case "connection": {
        const connection = frame["state"];
        if (connection !== "connecting" && connection !== "live" && connection !== "reconnecting" && connection !== "offline") {
          // The frame is malformed, not about an unknown run: the reason names
          // the frame's problem rather than a run's.
          return { kind: "ignored", reason: "malformed_frame" };
        }
        this.#commit({ ...this.#state, connection });
        return { kind: "applied", advanced: false };
      }
      case "error":
        return this.#applyError(frame);
      default:
        return { kind: "ignored", reason: "unknown_run" };
    }
  }

  #applySnapshot(frame: ServerFrame): ProjectionOutcome {
    const runId = frame["runId"];
    if (typeof runId !== "string") return { kind: "ignored", reason: "unknown_run" };

    const state = frame["state"] as
      | {
          executions?: (ExecutionRow & { activeEntryRefs?: string[] })[];
          checkpoints?: CheckpointRow[];
          presentationRefs?: string[];
          usageRefs?: string[];
        }
      | undefined;
    if (state === undefined) return { kind: "ignored", reason: "unknown_run" };

    const executions = new Map<string, ExecutionRow>();
    const entries = new Map<string, NativeEntryRow>();
    for (const row of state.executions ?? []) {
      executions.set(row.id, row);
      // The snapshot's active entries are the history a client attaches into.
      // Without them an attach would show an empty session until the next live
      // event, which reads as an execution that has produced nothing.
      //
      // The snapshot carries references, not positions: the array is the
      // branch order the owner enumerated, so the index is that order made
      // explicit. A later `native_entry` event replaces this placement with the
      // recorded position.
      (row.activeEntryRefs ?? []).forEach((entryRef, position) => {
        if (entries.has(entryRef)) return;
        entries.set(entryRef, { entryRef, sessionId: row.id, position });
      });
    }
    const checkpoints = new Map<string, CheckpointRow>();
    for (const row of state.checkpoints ?? []) checkpoints.set(row.id, row);

    this.#commit({
      ...this.#state,
      runId,
      ...(typeof frame["cursor"] === "string" ? { cursor: frame["cursor"] } : {}),
      executions,
      checkpoints,
      entries,
      deltas: new Map(),
      presentationRefs: (state.presentationRefs ?? []).filter((reference) => typeof reference === "string"),
      usageRefs: (state.usageRefs ?? []).filter((reference) => typeof reference === "string"),
      confirmedRevision: 0,
      // An accepted attachment is the opposite of a refusal: a run that was
      // reported unavailable and now answers is available again, and a refusal
      // reported against an earlier request no longer describes anything.
      unavailable: undefined,
      refusedRequest: undefined,
    });
    return { kind: "applied", advanced: true };
  }

  #applyEvent(frame: ServerFrame): ProjectionOutcome {
    const runId = frame["runId"];
    // An event for a run this projection never attached to cannot be placed.
    if (typeof runId !== "string" || this.#state.runId === undefined || this.#state.runId !== runId) {
      return { kind: "ignored", reason: "unknown_run" };
    }

    const event = frame["event"] as
      | {
          kind: string;
          executionId: string;
          revision: number;
          recordRef?: string;
          execution?: ExecutionRow;
          position?: number;
          parentEntryRef?: string;
        }
      | undefined;
    if (event === undefined) return { kind: "ignored", reason: "unknown_run" };

    const existing = this.#state.executions.get(event.executionId);
    if (existing !== undefined && event.revision < existing.revision) {
      return { kind: "ignored", reason: "stale_revision" };
    }

    // An `execution` event carries the whole fact, so an identity the client has
    // never seen is added rather than dropped. The snapshot is the only place
    // the set is enumerated, and re-sending it would reset the confirmed
    // position and re-deliver every entry the client already holds.
    //
    // Only an `execution` event may change an execution's revision. Every other
    // event's `revision` is the durable sequence, which orders frames; writing
    // it into the row would make a control submission compare a sequence number
    // against a control revision and be refused as a conflict.
    const executions = new Map(this.#state.executions);
    if (event.kind === "execution" && event.execution !== undefined) {
      executions.set(event.execution.id, event.execution);
    }

    // A native-entry event adds the row the trajectory renders; other event
    // kinds only move the execution's revision. The row's position comes from
    // the event, so a replay orders rows the same way the live stream did.
    const entries = new Map(this.#state.entries);
    if (event.kind === "native_entry" && event.recordRef !== undefined && !entries.has(event.recordRef)) {
      entries.set(event.recordRef, {
        entryRef: event.recordRef,
        sessionId: event.executionId,
        position: typeof event.position === "number" ? event.position : entries.size,
        ...(event.parentEntryRef === undefined ? {} : { parentEntryRef: event.parentEntryRef }),
      });
    }

    // A presentation event is the run showing something after this client
    // attached. It carries no entry: the display reads it from the published
    // references, and the snapshot is where the list starts, not where it ends.
    // A reference already listed is the same presentation announced again, so
    // the list records it once.
    const presentationRefs = event.kind === "presentation"
      && event.recordRef !== undefined
      && !this.#state.presentationRefs.includes(event.recordRef)
      ? [...this.#state.presentationRefs, event.recordRef]
      : this.#state.presentationRefs;

    // A usage event names one published usage record. It is collected the same way
    // and for the same reason: the reference is the fact the client has, and the
    // numbers inside it are read from the record rather than assumed from the event.
    // A record announced twice is one record.
    const usageRefs = event.kind === "usage"
      && event.recordRef !== undefined
      && !this.#state.usageRefs.includes(event.recordRef)
      ? [...this.#state.usageRefs, event.recordRef]
      : this.#state.usageRefs;

    this.#commit({
      ...this.#state,
      ...(typeof frame["cursor"] === "string" ? { cursor: frame["cursor"] } : {}),
      executions,
      entries,
      presentationRefs,
      usageRefs,
      // An accepted event means the projection moved on, so a refusal reported
      // against an earlier request no longer describes what the reader is shown.
      refusedRequest: undefined,
      confirmedRevision: Math.max(this.#state.confirmedRevision, event.revision),
    });
    return { kind: "applied", advanced: true };
  }

  #applyDelta(frame: ServerFrame): ProjectionOutcome {
    const executionId = frame["executionId"];
    const streamId = frame["streamId"];
    const text = frame["text"];
    if (typeof executionId !== "string" || typeof streamId !== "string" || typeof text !== "string") {
      return { kind: "ignored", reason: "unknown_run" };
    }

    const deltas = new Map(this.#state.deltas);
    deltas.set(`${executionId}:${streamId}`, `${deltas.get(`${executionId}:${streamId}`) ?? ""}${text}`);

    // A transient stream never advances the durable position.
    this.#commit({ ...this.#state, deltas });
    return { kind: "applied", advanced: false };
  }

  #applyCaughtUp(frame: ServerFrame): ProjectionOutcome {
    this.#commit({
      ...this.#state,
      ...(typeof frame["cursor"] === "string" ? { cursor: frame["cursor"] } : {}),
    });
    return { kind: "applied", advanced: false };
  }

  #applyReset(frame: ServerFrame): ProjectionOutcome {
    // The durable projection is discarded and the caller reattaches without a
    // cursor. The connection is still live, so its state is not `offline`.
    this.#commit({
      ...emptyProjectionState(),
      connection: this.#state.connection,
      ...(typeof frame["runId"] === "string" ? { runId: frame["runId"] } : {}),
    });
    return { kind: "reset_required" };
  }

  /**
   * Records a refusal so the view reports the run as unavailable.
   *
   * A refused attachment is a result, not a malformed frame: the host answered
   * that this principal may not observe the run. Reporting it as ignored would
   * leave the workspace showing the empty projection an attach starts from,
   * which is indistinguishable from a run that has produced nothing.
   */
  #applyError(frame: ServerFrame): ProjectionOutcome {
    const code = frame["code"];
    if (typeof code !== "string") return { kind: "ignored", reason: "malformed_frame" };

    // A request the host refused is answered against that request. The
    // subscription it was sent over is untouched, because a selection that was
    // refused must leave the run the client is reading exactly as it was.
    if (typeof frame["requestId"] === "string") {
      // The refusal names the request it answers, so it is kept against that
      // request: the reader asked for one thing, and this is the result.
      this.#commit({
        ...this.#state,
        refusedRequest: {
          requestId: frame["requestId"],
          code,
          message: typeof frame["message"] === "string" ? frame["message"] : code,
        },
      });
      return { kind: "request_refused", code };
    }

    // Only the refusals the observation contract names make a run unavailable.
    // `malformed_frame` and `unknown_frame` describe the client's own frame, and
    // treating them as a refusal of the run would report a healthy run as gone.
    if (code !== "forbidden" && code !== "observation_unavailable") {
      return { kind: "ignored", reason: "frame_rejected" };
    }

    // An attachment refusal closes it: the durable projection the host never
    // delivered is not kept as if it were still being observed.
    this.#commit({
      ...emptyProjectionState(),
      connection: this.#state.connection,
      unavailable: { code, message: typeof frame["message"] === "string" ? frame["message"] : code },
    });
    return { kind: "refused", code };
  }

  #commit(state: ProjectionState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener(state);
  }
}
