/**
 * Maps a durable event to the frame the observation endpoint broadcasts.
 *
 * The client contract names the changed object by reference and orders frames by
 * the durable sequence, so an event that has no published reference cannot be
 * broadcast: the client would be told to read a record that does not exist. Such
 * an event stays durable and is simply not announced.
 *
 * An `execution` event is the exception: its fact is read from the authoritative
 * execution row rather than from a published record, because the row is what the
 * snapshot enumerates and a second copy could disagree with it.
 */

import type { EventInput, ExecutionRow, ExecutionStore, NativeEntryRow } from "../storage/execution-store.js";

import type { SequencedWorkspaceEvent } from "./observation.js";

export type WorkspaceEventKind =
  | "execution"
  | "checkpoint"
  | "native_entry"
  | "invocation"
  | "presentation"
  | "usage";

const KINDS: ReadonlySet<string> = new Set<WorkspaceEventKind>([
  "execution",
  "checkpoint",
  "native_entry",
  "invocation",
  "presentation",
  "usage",
]);

/** The execution fact a client needs to add or replace one row. */
export interface ExecutionFact {
  id: string;
  role: ExecutionRow["role"];
  parentId?: string;
  generation: string;
  state: string;
  revision: number;
  /**
   * What an unnamed session is displayed by.
   *
   * `docs/storage.md` §Database relations holds these as storage facts, but a client never reads
   * the store: it reads the frames this function builds. A field the store keeps and this omits
   * would be a fact no viewer can see.
   */
  startedAt?: string;
  firstTaskSummary?: string;
  /**
   * The direction a Fork was started with.
   *
   * `docs/views/run-workspace.md` §ExecutionRow declares it on the row a client reads, and the
   * store column alone reaches no viewer. Absent on a row recorded before the column existed;
   * `docs/run-lifecycle.md` §Fork direction on the record makes that absent value mean unknown.
   */
  direction?: "retain_task" | "release_task";
}

export type WorkspaceEvent =
  | { kind: "execution"; executionId: string; revision: number; execution: ExecutionFact }
  | { kind: "native_entry"; executionId: string; revision: number; recordRef: string; position: number; parentEntryRef?: string }
  | { kind: "checkpoint" | "invocation" | "presentation" | "usage"; executionId: string; revision: number; recordRef: string };

export interface WorkspaceEventSources {
  /** The authoritative row; the snapshot enumerates the same rows. */
  executionOf(executionId: string): ExecutionRow | undefined;
  /** The indexed native entry, which carries the position and parent relation. */
  nativeEntryOf(sessionId: string, entryId: string): NativeEntryRow | undefined;
}

/**
 * The sources one store answers an event projection from.
 *
 * Live publication and durable replay both turn an event into the frame the
 * client reads, so they must read the same facts: a live frame built from one
 * row and a replayed frame built from another would make catching up change what
 * the workspace shows. Stating the pair once is what keeps the two paths equal.
 */
export function storeEventSources(store: ExecutionStore): WorkspaceEventSources {
  return {
    executionOf: (id) => store.readExecution(id),
    nativeEntryOf: (sessionId, entryId) => store.readNativeEntry(sessionId, entryId),
  };
}

/**
 * Publishes every event a store appends to the observation endpoint.
 *
 * Three composition roots serve an observation socket, and all three must
 * announce the same events: a store wired in one place and not another would
 * leave a viewer of the same run seeing a different history depending on which
 * host it attached to.
 */
export function publishStoredEvents(
  store: ExecutionStore,
  observe: { publish(runId: string, sequenced: SequencedWorkspaceEvent): void },
): void {
  const sources = storeEventSources(store);
  store.onEvent((event, seq) => {
    const projected = workspaceEventOf(event, seq, sources);
    if (projected !== undefined) observe.publish(event.rootRunId, { sequence: seq, event: projected });
  });
}

/**
 * The display facts a row carries, projected once for every read path.
 *
 * `docs/storage.md` §Database relations holds these as storage facts, but a client never reads the
 * store: it reads the frame or the snapshot this host builds. Stated once because the event frame,
 * the run snapshot and the run listing all project the same three optional columns, and a column
 * added to one of them and not the others would reach a viewer only by the right path.
 *
 * Each key is absent rather than defaulted: a row from an earlier build has no start time and no
 * direction, and `docs/run-lifecycle.md` §Fork direction on the record makes that absence mean
 * unknown rather than either direction.
 */
export function displayFactsOf(row: ExecutionRow): Pick<ExecutionFact, "startedAt" | "firstTaskSummary" | "direction"> {
  return {
    ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
    ...(row.firstTaskSummary === undefined ? {} : { firstTaskSummary: row.firstTaskSummary }),
    ...(row.direction === undefined ? {} : { direction: row.direction }),
  };
}

export function executionFactOf(row: ExecutionRow): ExecutionFact {
  return {
    id: row.id,
    role: row.role,
    ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
    generation: row.activeGeneration,
    state: row.state,
    revision: row.revision,
    ...displayFactsOf(row),
  };
}

export function workspaceEventOf(
  event: EventInput,
  sequence: number,
  sources: WorkspaceEventSources,
): WorkspaceEvent | undefined {
  if (!KINDS.has(event.kind)) return undefined;

  if (event.kind === "execution") {
    const row = sources.executionOf(event.executionId);
    if (row === undefined) return undefined;
    return { kind: "execution", executionId: event.executionId, revision: sequence, execution: executionFactOf(row) };
  }

  if (event.payloadRef === undefined) return undefined;

  if (event.kind === "native_entry") {
    // Position and parent come from the index, not from arrival order: a replay
    // must produce the same row order as the live stream.
    const entry = event.nativeSessionId === undefined || event.nativeEntryId === undefined
      ? undefined
      : sources.nativeEntryOf(event.nativeSessionId, event.nativeEntryId);
    if (entry === undefined) return undefined;
    return {
      kind: "native_entry",
      executionId: event.executionId,
      revision: sequence,
      recordRef: event.payloadRef,
      position: entry.position,
      ...(entry.parentEntryId === undefined ? {} : { parentEntryRef: entry.parentEntryId }),
    };
  }

  return {
    kind: event.kind as "checkpoint" | "invocation" | "presentation" | "usage",
    executionId: event.executionId,
    revision: sequence,
    recordRef: event.payloadRef,
  };
}
