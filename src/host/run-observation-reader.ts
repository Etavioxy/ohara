import type { ExecutionStore, ExecutionRole } from "../storage/execution-store.js";
import type { ExecutionState } from "../run/control.js";
import { parseReference } from "../storage/reference.js";
import { storeEventSources, workspaceEventOf, type WorkspaceEvent } from "./observation-events.js";

export interface RunSnapshot {
  executions: {
    id: string;
    role: ExecutionRole;
    parentId?: string;
    generation: string;
    state: ExecutionState;
    revision: number;
    activeEntryRefs: string[];
  }[];
  checkpoints: { id: string; executionId: string; resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}

export interface RunObservationReaderOptions {
  store: ExecutionStore;
  authorizeExecution(principalId: string, executionId: string): boolean;
  authorizeRecord(principalId: string, policyRef: string): boolean;
  /** The owning native reader supplies active lineage, not a guessed latest entry. */
  activeEntryIdsOf(sessionId: string): readonly string[] | undefined;
  /**
   * Reports whether a checkpoint can actually be resumed.
   *
   * Readable is not resumable: a checkpoint whose references no longer resolve,
   * or whose pending effects lost their reconciled disposition, is still a
   * readable record while `resume` refuses it. Reporting readability as
   * resumability enables a control that then fails, so the question is answered
   * by the service that owns the rule.
   */
  isResumable?(checkpointId: string): boolean;
}

const states: ReadonlySet<string> = new Set<ExecutionState>([
  "ready", "running", "waiting", "stopping", "stopped", "completed", "failed", "interrupted",
]);

/** Reads authorized domain facts; it does not construct a client layout or view model. */
export class RunObservationReader {
  readonly #options: RunObservationReaderOptions;

  constructor(options: RunObservationReaderOptions) {
    this.#options = options;
  }

  snapshot(principalId: string, runId: string): RunSnapshot | undefined {
    const { store, authorizeExecution, authorizeRecord, activeEntryIdsOf } = this.#options;
    if (!authorizeExecution(principalId, runId)) return undefined;
    const root = store.readExecution(runId);
    if (root === undefined) return undefined;
    const rows = [root, ...store.readRunExecutions(root.rootRunId).filter((row) => row.id !== root.id)]
      .filter((row) => authorizeExecution(principalId, row.id));
    const executions: RunSnapshot["executions"] = rows.map((row) => {
      if (!states.has(row.state)) throw new Error("invalid_execution_state");
      const generation = store.readGenerations(row.id).find((candidate) => candidate.generation === row.activeGeneration);
      const events = store.readEvents(row.id, (policy) => authorizeRecord(principalId, policy), { generation: row.activeGeneration });
      const references = new Map(events.filter((event) =>
        event.kind === "native_entry" && event.nativeSessionId === generation?.sessionId && event.payloadRef !== undefined,
      ).map((event) => [event.nativeEntryId, event.payloadRef!]));
      const active = generation === undefined ? [] : activeEntryIdsOf(generation.sessionId) ?? [];
      return {
        id: row.id, role: row.role,
        ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
        generation: row.activeGeneration, state: row.state as ExecutionState, revision: row.revision,
        // The snapshot is a third place a row becomes what a client sees, beside the single read
        // and the run listing. A field carried by two of the three would reach a viewer only when
        // it happened to arrive by the right path.
        ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
        ...(row.firstTaskSummary === undefined ? {} : { firstTaskSummary: row.firstTaskSummary }),
        ...(row.direction === undefined ? {} : { direction: row.direction }),
        activeEntryRefs: active.flatMap((entryId) => {
          const reference = references.get(entryId);
          return reference === undefined ? [] : [reference];
        }),
      };
    });
    // Checkpoints are read from the store rather than reported as an empty list:
    // an empty list is a claim that none exist, and it would leave resume and
    // fork permanently disabled for an execution that has one.
    //
    // Readable and resumable are two different facts. The record's own policy
    // decides whether the reader may see it; whether it can be resumed is the
    // checkpoint service's rule, because a reference can stop resolving after
    // capture. Reporting readability as resumability would enable a control
    // that then refuses, so the service answers that question.
    const checkpoints = rows.flatMap((row) =>
      store.readCheckpoints(row.id).map((checkpoint) => {
        const reference = parseReference(checkpoint.stateRef);
        const record = store.readRecord(reference.id, reference.revision, (policy) => authorizeRecord(principalId, policy));
        return {
          id: checkpoint.checkpointId,
          executionId: checkpoint.executionId,
          resumable: record !== undefined && (this.#options.isResumable?.(checkpoint.checkpointId) ?? false),
          positionRef: checkpoint.stateRef,
        };
      }));

    // A presentation is a published record the run produced; the snapshot names
    // the references so a client can open one without a second query.
    const presentationRefs = rows.flatMap((row) =>
      store.readEvents(row.id, (policy) => authorizeRecord(principalId, policy), { generation: row.activeGeneration })
        .filter((event) => event.kind === "presentation" && event.payloadRef !== undefined)
        .map((event) => event.payloadRef!));

    return { executions, checkpoints, presentationRefs };
  }

  /** Reads the same authorized event facts for durable cursor replay. */
  events(
    principalId: string,
    runId: string,
    afterSequence: number,
    throughSequence: number,
  ): { sequence: number; event: WorkspaceEvent }[] | undefined {
    const { store, authorizeExecution, authorizeRecord } = this.#options;
    if (!authorizeExecution(principalId, runId)) return undefined;
    const root = store.readExecution(runId);
    if (root === undefined) return undefined;
    const rows = [root, ...store.readRunExecutions(root.rootRunId).filter((row) => row.id !== root.id)]
      .filter((row) => authorizeExecution(principalId, row.id));

    // One generation per execution, the same one the snapshot enumerates: a
    // relaunch retires the events of the generation it left behind, and a
    // replay that read every generation would hand a catching-up client rows
    // the snapshot it replaces would not have named.
    return rows.flatMap((row) => store.readEvents(
      row.id,
      (policy) => authorizeRecord(principalId, policy),
      { generation: row.activeGeneration, afterSeq: afterSequence },
    ))
      .filter((event) => event.seq <= throughSequence)
      .flatMap((event) => {
        const projected = workspaceEventOf(event, event.seq, storeEventSources(store));
        return projected === undefined ? [] : [{ sequence: event.seq, event: projected }];
      })
      .sort((left, right) => left.sequence - right.sequence);
  }
}
