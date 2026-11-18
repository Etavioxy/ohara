/**
 * Schedules prompt delivery to an execution.
 *
 * A delivery record contains its identity, execution generation, prompt
 * reference, condition and delivery state. Conditions are `initial`, `time`
 * with an instant, or `hook` with an observable event reference. Each schedule
 * is one-shot; recurring delivery requires another explicit schedule.
 *
 * The host never evaluates model-generated arbitrary predicate code.
 */

import { randomUUID } from "node:crypto";

export type DeliveryCondition =
  | { kind: "initial" }
  | { kind: "time"; at: string }
  | { kind: "hook"; eventKind: "task_transition" | "invocation_started" | "invocation_finished" | "turn_settled" };

export type DeliveryState = "pending" | "delivered" | "cancelled" | "invalidated";

const DELIVERY_CONDITION_KINDS: ReadonlySet<string> = new Set(["initial", "time", "hook"]);
const HOOK_EVENT_KINDS: ReadonlySet<string> = new Set([
  "task_transition",
  "invocation_started",
  "invocation_finished",
  "turn_settled",
]);
const DELIVERY_STATES: ReadonlySet<string> = new Set(["pending", "delivered", "cancelled", "invalidated"]);

/**
 * The delivery condition a persisted payload holds, or `undefined` when it is
 * not one.
 *
 * `docs/run-lifecycle.md` §Orchestration defines the conditions and the
 * serialized delivery. A row written by an older build, or corrupted, names no
 * protocol position: adopting it as a pending delivery would fire a delivery
 * with a condition the host never wrote.
 */
function deliveryConditionOf(value: unknown): DeliveryCondition | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { kind?: unknown; at?: unknown; eventKind?: unknown };
  if (typeof candidate.kind !== "string" || !DELIVERY_CONDITION_KINDS.has(candidate.kind)) return undefined;
  if (candidate.kind === "time") {
    return typeof candidate.at === "string" ? { kind: "time", at: candidate.at } : undefined;
  }
  if (candidate.kind === "hook") {
    return typeof candidate.eventKind === "string" && HOOK_EVENT_KINDS.has(candidate.eventKind)
      ? { kind: "hook", eventKind: candidate.eventKind as "task_transition" | "invocation_started" | "invocation_finished" | "turn_settled" }
      : undefined;
  }
  return { kind: "initial" };
}

/** The delivery state a persisted row holds, or `undefined` when it is not one. */
function deliveryStateOf(value: unknown): DeliveryState | undefined {
  return typeof value === "string" && DELIVERY_STATES.has(value) ? (value as DeliveryState) : undefined;
}

export interface ScheduleRequest {
  executionId: string;
  generation: string;
  promptRef: string;
  condition: DeliveryCondition;
  expectedRevision: number;
}

export interface DeliveryRecord {
  deliveryId: string;
  executionId: string;
  generation: string;
  promptRef: string;
  condition: DeliveryCondition;
  state: DeliveryState;
}

/**
 * Where deliveries are kept.
 *
 * `docs/storage.md` §Schema names the `orchestration` table, so a delivery that
 * lived only in this process would be lost by the restart that has to decide
 * whether it still fires.
 */
export interface OrchestrationStore {
  recordOrchestration(row: {
    id: string;
    executionId: string;
    generation: string;
    conditionJson: string;
    promptRef: string;
    state: string;
    requestId?: string;
  }): void;
  updateOrchestrationState(id: string, state: string): void;
  readOrchestration(id: string): {
    id: string;
    executionId: string;
    generation: string;
    conditionJson: string;
    promptRef: string;
    state: string;
  } | undefined;
  readOrchestrationOf(executionId: string): {
    id: string;
    executionId: string;
    generation: string;
    conditionJson: string;
    promptRef: string;
    state: string;
  }[];
}

export interface OrchestrationServiceOptions {
  /** Where deliveries are kept; omitted only where nothing survives the process. */
  store?: OrchestrationStore;
}

export class OrchestrationService {
  readonly #deliveries = new Map<string, DeliveryRecord>();
  readonly #options: OrchestrationServiceOptions;

  constructor(options: OrchestrationServiceOptions = {}) {
    this.#options = options;
  }

  schedule(request: ScheduleRequest & { predicate?: unknown }): DeliveryRecord {
    if ("predicate" in request && request.predicate !== undefined) {
      throw new Error("the host does not evaluate model-generated predicate code");
    }
    const record: DeliveryRecord = {
      deliveryId: randomUUID(),
      executionId: request.executionId,
      generation: request.generation,
      promptRef: request.promptRef,
      condition: request.condition,
      state: "pending",
    };
    this.#deliveries.set(record.deliveryId, record);
    // Written when it is scheduled rather than when it fires: a restart has to
    // know a delivery was pending in order to decide whether it still should be.
    this.#options.store?.recordOrchestration({
      id: record.deliveryId,
      executionId: record.executionId,
      generation: record.generation,
      conditionJson: JSON.stringify(record.condition),
      promptRef: record.promptRef,
      state: record.state,
    });
    return record;
  }

  pendingFor(executionId: string): DeliveryRecord[] {
    return this.#recordsOf(executionId).filter((record) => record.state === "pending");
  }

  allFor(executionId: string): DeliveryRecord[] {
    return this.#recordsOf(executionId);
  }

  /**
   * The deliveries an execution owns, read from the store when this process did
   * not schedule them.
   *
   * `docs/run-lifecycle.md` §Orchestration: a restart has to know a delivery was
   * pending in order to decide whether it still should be. A map that only held
   * what this process scheduled would report no pending work after a restart,
   * and the delivery would be lost rather than decided.
   */
  #recordsOf(executionId: string): DeliveryRecord[] {
    const inMemory = [...this.#deliveries.values()].filter((record) => record.executionId === executionId);
    if (this.#options.store === undefined) return inMemory;
    const known = new Set(inMemory.map((record) => record.deliveryId));
    const restored = this.#options.store
      .readOrchestrationOf(executionId)
      .filter((row) => !known.has(row.id))
      .map((row) => {
        const condition = deliveryConditionOf(JSON.parse(row.conditionJson));
        const state = deliveryStateOf(row.state);
        if (condition === undefined) {
          throw new Error(`the persisted delivery ${row.id} carries a condition this host does not define`);
        }
        if (state === undefined) {
          throw new Error(`the persisted delivery ${row.id} carries a state this host does not define`);
        }
        const record: DeliveryRecord = {
          deliveryId: row.id,
          executionId: row.executionId,
          generation: row.generation,
          promptRef: row.promptRef,
          condition,
          state,
        };
        // Adopted into the map so a later state change updates the same record
        // rather than writing a second row for one delivery.
        this.#deliveries.set(record.deliveryId, record);
        return record;
      });
    return [...inMemory, ...restored];
  }

  markDelivered(deliveryId: string): DeliveryRecord {
    const record = this.#deliveryOf(deliveryId);
    if (record.state === "pending") {
      record.state = "delivered";
      this.#options.store?.updateOrchestrationState(deliveryId, record.state);
    }
    return record;
  }

  /** Cancellation succeeds only before submission; otherwise the recorded state is returned. */
  cancel(deliveryId: string): DeliveryRecord {
    const record = this.#deliveryOf(deliveryId);
    if (record.state === "pending") {
      record.state = "cancelled";
      this.#options.store?.updateOrchestrationState(deliveryId, record.state);
    }
    return record;
  }

  /**
   * One delivery, adopted from the store when this process did not schedule it.
   *
   * A state change on a delivery the previous process scheduled has to update
   * that row rather than report the delivery as unknown: the restart's whole
   * purpose is to decide what the pending work should become.
   */
  #deliveryOf(deliveryId: string): DeliveryRecord {
    const inMemory = this.#deliveries.get(deliveryId);
    if (inMemory !== undefined) return inMemory;
    const row = this.#options.store?.readOrchestration(deliveryId);
    if (row === undefined) throw new Error(`unknown delivery: ${deliveryId}`);
    const condition = deliveryConditionOf(JSON.parse(row.conditionJson));
    const state = deliveryStateOf(row.state);
    if (condition === undefined) {
      throw new Error(`the persisted delivery ${row.id} carries a condition this host does not define`);
    }
    if (state === undefined) {
      throw new Error(`the persisted delivery ${row.id} carries a state this host does not define`);
    }
    const record: DeliveryRecord = {
      deliveryId: row.id,
      executionId: row.executionId,
      generation: row.generation,
      promptRef: row.promptRef,
      condition,
      state,
    };
    this.#deliveries.set(record.deliveryId, record);
    return record;
  }

  /** Stop and resume invalidate pending deliveries from the superseded generation. */
  invalidateGeneration(executionId: string, generation: string): void {
    // Swept through #recordsOf, not the bare map: a stop after a restart has to
    // reach the deliveries the previous process scheduled, which the map holds
    // only once they are adopted from the store.
    for (const record of this.#recordsOf(executionId)) {
      if (record.generation === generation && record.state === "pending") {
        record.state = "invalidated";
        this.#options.store?.updateOrchestrationState(record.deliveryId, record.state);
      }
    }
  }

  /**
   * Invalidates every pending delivery an execution owns, whatever generation.
   *
   * A stop cancels the work the execution owns, and that work is not confined to
   * one generation: a delivery scheduled before a resume belongs to the earlier
   * generation and would otherwise still fire.
   */
  invalidateAllFor(executionId: string): void {
    for (const record of this.#recordsOf(executionId)) {
      if (record.state === "pending") {
        record.state = "invalidated";
        this.#options.store?.updateOrchestrationState(record.deliveryId, record.state);
      }
    }
  }
}
