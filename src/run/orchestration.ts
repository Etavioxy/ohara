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

export class OrchestrationService {
  readonly #deliveries = new Map<string, DeliveryRecord>();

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
    if (record.state === "pending") record.state = "delivered";
    return record;
  }

  /** Cancellation succeeds only before submission; otherwise the recorded state is returned. */
  cancel(deliveryId: string): DeliveryRecord {
    const record = this.#deliveries.get(deliveryId);
    if (record === undefined) throw new Error(`unknown delivery: ${deliveryId}`);
    if (record.state === "pending") record.state = "cancelled";
    return record;
  }

  /** Stop and resume invalidate pending deliveries from the superseded generation. */
  invalidateGeneration(executionId: string, generation: string): void {
    for (const record of this.#deliveries.values()) {
      if (record.executionId === executionId && record.generation === generation && record.state === "pending") {
        record.state = "invalidated";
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
      }
    }
  }
}
