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
    return [...this.#deliveries.values()].filter(
      (record) => record.executionId === executionId && record.state === "pending",
    );
  }

  allFor(executionId: string): DeliveryRecord[] {
    return [...this.#deliveries.values()].filter((record) => record.executionId === executionId);
  }

  markDelivered(deliveryId: string): DeliveryRecord {
    const record = this.#deliveries.get(deliveryId);
    if (record === undefined) throw new Error(`unknown delivery: ${deliveryId}`);
    if (record.state === "pending") {
      record.state = "delivered";
      this.#options.store?.updateOrchestrationState(deliveryId, record.state);
    }
    return record;
  }

  /** Cancellation succeeds only before submission; otherwise the recorded state is returned. */
  cancel(deliveryId: string): DeliveryRecord {
    const record = this.#deliveries.get(deliveryId);
    if (record === undefined) throw new Error(`unknown delivery: ${deliveryId}`);
    if (record.state === "pending") {
      record.state = "cancelled";
      this.#options.store?.updateOrchestrationState(deliveryId, record.state);
    }
    return record;
  }

  /** Stop and resume invalidate pending deliveries from the superseded generation. */
  invalidateGeneration(executionId: string, generation: string): void {
    for (const record of this.#deliveries.values()) {
      if (record.executionId === executionId && record.generation === generation && record.state === "pending") {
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
    for (const record of this.#deliveries.values()) {
      if (record.executionId === executionId && record.state === "pending") {
        record.state = "invalidated";
        this.#options.store?.updateOrchestrationState(record.deliveryId, record.state);
      }
    }
  }
}
