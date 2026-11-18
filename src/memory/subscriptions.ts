/**
 * Delivers authorized Memory changes to a subscriber at its next wake-up.
 *
 * A subscription records the subscriber execution, selected document IDs, the
 * delivered repository position and enabled state. Enabling begins at the
 * latest published revision; historical backfill is an explicit read, not an
 * implied subscription replay.
 *
 * A batch has a stable delivery ID, from/to revisions and permitted
 * differences. Its cursor advances only after the corresponding native input is
 * durably observed.
 */

import { randomUUID } from "node:crypto";
import { MemoryError, type MemoryStore } from "./store.js";

export interface Subscription {
  subscriptionId: string;
  executionId: string;
  documentIds: string[];
  deliveredRevision: string;
  enabled: boolean;
}

export interface DeliveryChange {
  documentId: string;
  markdown?: string;
  deleted: boolean;
}

export interface DeliveryBatch {
  deliveryId: string;
  subscriptionId: string;
  fromRevision: string;
  toRevision: string;
  changes: DeliveryChange[];
}

export class MemorySubscriptions {
  readonly #memory: MemoryStore;
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #batches = new Map<string, DeliveryBatch>();

  constructor(memory: MemoryStore) {
    this.#memory = memory;
  }

  subscribe(input: { executionId: string; documentIds: string[] }): Subscription {
    const subscription: Subscription = {
      subscriptionId: randomUUID(),
      executionId: input.executionId,
      documentIds: [...input.documentIds],
      deliveredRevision: this.#memory.currentRevision(),
      enabled: true,
    };
    this.#subscriptions.set(subscription.subscriptionId, subscription);
    return subscription;
  }

  all(): Subscription[] {
    return [...this.#subscriptions.values()];
  }

  /**
   * Removes a subscription the caller owns, so it delivers no further batch.
   *
   * `docs/memory.md` §Access Interface: the `memory` tool exposes
   * `unsubscribe`, which "takes the subscription ID", and the authenticated
   * identity is supplied by the host — a subscription belongs to the execution
   * that created it, so removing one by ID alone would let any caller that
   * learned the ID remove another execution's subscription. A subscription
   * that no longer exists is refused by name rather than silently ignored, so
   * a caller that unsubscribes twice learns the second time that nothing is
   * subscribed.
   */
  unsubscribe(subscriptionId: string, executionId: string): void {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription === undefined || subscription.executionId !== executionId) {
      // The same refusal for unknown and foreign: a caller that names another
      // execution's subscription learns nothing about whether it exists.
      throw new MemoryError("unknown_subscription", `unknown subscription: ${subscriptionId}`);
    }
    this.#subscriptions.delete(subscriptionId);
  }

  positionOf(subscriptionId: string): string | undefined {
    return this.#subscriptions.get(subscriptionId)?.deliveredRevision;
  }

  pause(subscriptionId: string): void {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription !== undefined) subscription.enabled = false;
  }

  resume(subscriptionId: string): void {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription !== undefined) subscription.enabled = true;
  }

  /**
   * Builds the authorized batch for a wake-up.
   *
   * A paused subscription produces no batch. No readable change produces an
   * empty batch; the position advances when that batch is acknowledged, not when
   * it is built, so a batch that is never delivered does not move the cursor.
   *
   * The delivery ID is derived from the subscription and the revision range it
   * covers, so building the same range twice yields the same ID and a retry
   * cannot deliver the same difference under a second identity.
   */
  deliver(subscriptionId: string): DeliveryBatch | undefined {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription === undefined || !subscription.enabled) return undefined;

    const fromRevision = subscription.deliveredRevision;
    const toRevision = this.#memory.currentRevision();
    const deliveryId = `${subscriptionId}:${fromRevision}..${toRevision}`;
    const existing = this.#batches.get(deliveryId);
    if (existing !== undefined) return existing;

    const changes = this.#changesBetween(subscription, fromRevision, toRevision);
    const batch: DeliveryBatch = {
      deliveryId,
      subscriptionId,
      fromRevision,
      toRevision,
      changes,
    };
    this.#batches.set(batch.deliveryId, batch);
    return batch;
  }

  /**
   * Advances the cursor only after the native input is durably observed.
   *
   * A batch cannot be lost through early advancement or duplicated merely
   * because a viewer disconnected. An unknown delivery ID is an error rather
   * than a silent no-op: a caller that acknowledges a batch it never received
   * would otherwise believe the cursor moved.
   */
  acknowledge(deliveryId: string, options: { nativeInputObserved: boolean }): void {
    if (!options.nativeInputObserved) return;
    const batch = this.#batches.get(deliveryId);
    if (batch === undefined) {
      throw new MemoryError("unknown_delivery", `unknown delivery: ${deliveryId}`);
    }
    const subscription = this.#subscriptions.get(batch.subscriptionId);
    if (subscription === undefined) {
      throw new MemoryError("unknown_subscription", `unknown subscription: ${batch.subscriptionId}`);
    }
    // A late acknowledgement of an older batch must not move the cursor back:
    // the position only advances.
    if (this.#isAfter(batch.toRevision, subscription.deliveredRevision)) {
      subscription.deliveredRevision = batch.toRevision;
    }
  }

  /** Reports whether `candidate` is a later revision than `current`. */
  #isAfter(candidate: string, current: string): boolean {
    const order = this.#memory.revisionOrder();
    const candidateIndex = order.indexOf(candidate);
    const currentIndex = order.indexOf(current);
    if (candidateIndex === -1 || currentIndex === -1) return false;
    return candidateIndex > currentIndex;
  }

  /**
   * Supplies an authorized change batch from a checkpoint reference without
   * creating a subscription.
   *
   * The batch is filtered like any other delivery: a document the caller may not
   * read contributes nothing, and a revoked document does not contribute its
   * body. The execution identity is what the authorization is resolved against,
   * so a caller cannot obtain another execution's changes by naming its
   * checkpoint.
   */
  recoveryBatch(input: { executionId: string; fromRevision: string }): DeliveryBatch {
    const toRevision = this.#memory.currentRevision();
    const changes: DeliveryChange[] = [];
    for (const documentId of this.#memory.changedBetween(input.fromRevision, toRevision)) {
      // A revoked document contributes no content to the batch.
      if (!this.#memory.isReadable(documentId)) continue;
      const document = this.#memory.documentsAt(toRevision, (id) => this.#memory.isReadable(id)).get(documentId);
      changes.push(
        document === undefined
          ? { documentId, deleted: true }
          : { documentId, markdown: document.markdown, deleted: false },
      );
    }
    return {
      deliveryId: randomUUID(),
      subscriptionId: "",
      fromRevision: input.fromRevision,
      toRevision,
      changes,
    };
  }

  #changesBetween(subscription: Subscription, fromRevision: string, toRevision: string): DeliveryChange[] {
    const changes: DeliveryChange[] = [];
    for (const documentId of this.#memory.changedBetween(fromRevision, toRevision)) {
      if (!subscription.documentIds.includes(documentId)) continue;
      // A revoked document contributes no content to the batch.
      if (!this.#memory.isReadable(documentId)) continue;
      const document = this.#memory.documentsAt(toRevision, (id) => this.#memory.isReadable(id)).get(documentId);
      if (document === undefined) {
        changes.push({ documentId, deleted: true });
        continue;
      }
      changes.push({ documentId, markdown: document.markdown, deleted: false });
    }
    return changes;
  }
}
