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
  /**
   * The permitted difference between the two sides, when both are readable.
   *
   * `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
   * require access; newly granted access can supply current content without
   * exposing an unauthorized old version." An absent diff is a diff that may not
   * be displayed: the batch still carries the current content when that content
   * is readable, and never the old side.
   */
  unified?: string;
}

export interface DeliveryBatch {
  deliveryId: string;
  subscriptionId: string;
  fromRevision: string;
  toRevision: string;
  changes: DeliveryChange[];
}

/**
 * The durable store a subscription set writes through.
 *
 * `docs/storage.md` declares `subscriptions` — "id PK, execution_id FK,
 * documents_json, delivered_commit, enabled" — and
 * `docs/testing/verification.md` §Memory workspace requires that "a paused
 * subscription resumes from its retained position". A position a process holds
 * in a Map is lost on restart, so the position and the paused state are records.
 */
/**
 * Authorizes one revision of a document for the executing subscriber.
 *
 * `docs/storage.md` §Policies: "Effective access intersects the resource grant with
 * execution scope. User access authenticated by the host and Agent identities are
 * distinct." So a delivered batch is judged as the subscriber's execution, not as
 * the host user: the store-wide callback answers for the host, and a subscription
 * that used it would hand an execution content its own scope never granted.
 */
export type SubscriberAuthorization = (executionId: string, documentId: string, repositoryRevision?: string) => boolean;

export interface SubscriptionStore {
  query<T>(sql: string, ...parameters: unknown[]): T[];
  run(sql: string, ...parameters: unknown[]): unknown;
  /**
   * Runs several statements as one durable unit.
   *
   * `docs/storage.md` §Durability: SQLite transactions are the durability unit.
   * An acknowledgement that removed the pending batch and advanced the cursor in
   * two separate writes would leave a crash window where the batch is gone and the
   * cursor never moved — `docs/memory.md` §Memory Subscription requires the host to
   * reconcile the input "before resending or advancing".
   */
  transaction?<T>(work: () => T): T;
}

export class MemorySubscriptions {
  readonly #memory: MemoryStore;
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #batches = new Map<string, DeliveryBatch>();
  readonly #store: SubscriptionStore | undefined;
  readonly #authority: SubscriberAuthorization | undefined;

  constructor(
    memory: MemoryStore,
    store?: SubscriptionStore,
    authority?: SubscriberAuthorization,
  ) {
    this.#memory = memory;
    // A store with no subscriber authority is one whose reader is the host itself;
    // then the store's own callback is the whole answer.
    this.#authority = authority;
    this.#store = store;
    if (store !== undefined) {
      // The shape `docs/storage.md` declares: "id PK, execution_id FK,
      // documents_json, delivered_commit, enabled". The `executions` table is the
      // host's, so a caller that cannot write it — a Memory-only store in a
      // fixture — is not required to for a subscription to be durable.
      store.run(
        `create table if not exists subscriptions (
           id text primary key,
           execution_id text not null,
           documents_json text not null,
           delivered_commit text,
           enabled integer not null default 1
         )`,
      );
      // `docs/memory.md` §Memory Subscription: "On a crash between submission and
      // acknowledgment, the host reconciles that input before resending or
      // advancing." A batch held only in a process cannot be reconciled after a
      // restart, so the pending batch is a record of its own.
      store.run(
        `create table if not exists subscription_batches (
           delivery_id text primary key,
           subscription_id text not null,
           from_commit text not null,
           to_commit text not null,
           changes_json text not null
         )`,
      );
      for (const row of store.query<{
        id: string;
        execution_id: string;
        documents_json: string;
        delivered_commit: string | null;
        enabled: number;
      }>(`select * from subscriptions`)) {
        this.#subscriptions.set(row.id, {
          subscriptionId: row.id,
          executionId: row.execution_id,
          documentIds: JSON.parse(row.documents_json) as string[],
          // A subscription that never delivered starts where the repository is
          // now, which is what an in-process one did when it was created.
          deliveredRevision: row.delivered_commit ?? memory.currentRevision(),
          enabled: row.enabled === 1,
        });
      }
      for (const row of store.query<{
        delivery_id: string;
        subscription_id: string;
        from_commit: string;
        to_commit: string;
        changes_json: string;
      }>(`select * from subscription_batches`)) {
        this.#batches.set(row.delivery_id, {
          deliveryId: row.delivery_id,
          subscriptionId: row.subscription_id,
          fromRevision: row.from_commit,
          toRevision: row.to_commit,
          changes: JSON.parse(row.changes_json) as DeliveryChange[],
        });
      }
    }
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
    this.#write(subscription);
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
    this.#store?.run(`delete from subscriptions where id = ?`, subscriptionId);
  }

  positionOf(subscriptionId: string): string | undefined {
    return this.#subscriptions.get(subscriptionId)?.deliveredRevision;
  }

  pause(subscriptionId: string): void {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription === undefined) return;
    subscription.enabled = false;
    this.#write(subscription);
  }

  resume(subscriptionId: string): void {
    const subscription = this.#subscriptions.get(subscriptionId);
    if (subscription === undefined) return;
    subscription.enabled = true;
    this.#write(subscription);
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
    // `docs/memory.md` §Memory Subscription: a batch "cannot be ... duplicated
    // merely because a viewer disconnected." A second delivery for the same
    // subscription before its acknowledgement would build a batch over an
    // overlapping range, because the cursor only moves on acknowledgement; the
    // already-submitted one is what the host is reconciling.
    const outstanding = this.pending(subscriptionId);
    if (outstanding !== undefined) return outstanding;

    const changes = this.#changesBetween(subscription, fromRevision, toRevision);
    const batch: DeliveryBatch = {
      deliveryId,
      subscriptionId,
      fromRevision,
      toRevision,
      changes,
    };
    this.#batches.set(batch.deliveryId, batch);
    this.#store?.run(
      `insert into subscription_batches (delivery_id, subscription_id, from_commit, to_commit, changes_json)
       values (?, ?, ?, ?, ?)
       on conflict(delivery_id) do nothing`,
      batch.deliveryId,
      batch.subscriptionId,
      batch.fromRevision,
      batch.toRevision,
      JSON.stringify(batch.changes),
    );
    return batch;
  }

  /**
   * The batch this subscription has submitted but not acknowledged.
   *
   * `docs/memory.md` §Memory Subscription: on a crash between submission and
   * acknowledgment "the host reconciles that input before resending or advancing",
   * so a pending batch has to be readable after a restart.
   */
  pending(subscriptionId: string): DeliveryBatch | undefined {
    for (const batch of this.#batches.values()) {
      if (batch.subscriptionId === subscriptionId) return batch;
    }
    return undefined;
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
      // The durable half commits first, as one transaction, and the in-memory
      // mirror moves only after it returned: a transaction that rolls back must
      // leave the process exactly as it was, or a retry would behave as
      // acknowledged while nothing was written.
      const nextRevision = batch.toRevision;
      const writeThrough = (): void => {
        // The acknowledged batch is no longer pending, so a restart cannot reconcile
        // something already reconciled.
        this.#store?.run(`delete from subscription_batches where delivery_id = ?`, batch.deliveryId);
        this.#write({ ...subscription, deliveredRevision: nextRevision });
      };
      if (this.#store !== undefined) {
        // `docs/storage.md` §Durability makes a SQLite transaction the unit, and
        // `docs/memory.md` §Memory Subscription requires the input be reconciled
        // "before resending or advancing". A store without transactions cannot
        // promise that, so an acknowledgement against one is refused rather than
        // performed as two writes.
        if (this.#store.transaction === undefined) {
          // `docs/storage.md` §Durability makes a transaction the unit, so this is
          // an unavailable capability rather than a failed acknowledgement — the
          // distinction `docs/testing/AGENTS.md` §Failure is a result draws, and
          // `unknown_delivery` already means something else: no such batch.
          throw new MemoryError(
            "unavailable",
            "the store cannot acknowledge atomically: it offers no transaction",
          );
        }
        this.#store.transaction(writeThrough);
      }
      // Only after the durable transaction returned.
      subscription.deliveredRevision = nextRevision;
      this.#batches.delete(batch.deliveryId);
    }
  }

  /** Writes one subscription through the durable store, when there is one. */
  #write(subscription: Subscription): void {
    this.#store?.run(
      `insert into subscriptions (id, execution_id, documents_json, delivered_commit, enabled)
       values (?, ?, ?, ?, ?)
       on conflict(id) do update set
         documents_json = excluded.documents_json,
         delivered_commit = excluded.delivered_commit,
         enabled = excluded.enabled`,
      subscription.subscriptionId,
      subscription.executionId,
      JSON.stringify(subscription.documentIds),
      subscription.deliveredRevision,
      subscription.enabled ? 1 : 0,
    );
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
      // A revoked document contributes no content to the batch, and the batch is
      // judged as the subscriber execution rather than as the host.
      if (!this.#isReadableFor(input.executionId, documentId)) continue;
      // Absent from the newest revision means deleted; filtered by policy means
      // nothing to deliver, not a tombstone.
      if (!this.#memory.hasDocumentAt(documentId, toRevision)) {
        // A deleted document has no policy at the destination to consult, so the
        // pair is read at the revision it was deleted from: `docs/memory.md`
        // §Memory Subscription asks that "both sides of each displayed diff require
        // access", and a tombstone for a pair the reader could not read would
        // disclose that the document existed and changed.
        if (!this.#isReadableFor(input.executionId, documentId, input.fromRevision)) continue;
        changes.push({ documentId, deleted: true });
        continue;
      }
      const document = this.#memory
        .documentsAt(toRevision, (id, revision) => this.#isReadableFor(input.executionId, id, revision))
        .get(documentId);
      if (document === undefined) continue;
      changes.push({ documentId, markdown: document.markdown, deleted: false });
    }
    return {
      deliveryId: randomUUID(),
      subscriptionId: "",
      fromRevision: input.fromRevision,
      toRevision,
      changes,
    };
  }

  /**
   * Whether the subscriber's execution may read one revision of a document.
   *
   * With no subscriber authority there is no one who can answer for an execution,
   * and the store's own callback answers for the host. Falling back to it would
   * silently judge a batch by the host's grants, which `docs/storage.md` §Policies
   * forbids — "effective access intersects the resource grant with execution
   * scope". So an absent authority delivers nothing, and a composition that wants
   * to deliver batches supplies one.
   */
  #isReadableFor(executionId: string, documentId: string, repositoryRevision?: string): boolean {
    if (this.#authority === undefined) return false;
    return this.#authority(executionId, documentId, repositoryRevision);
  }

  #changesBetween(subscription: Subscription, fromRevision: string, toRevision: string): DeliveryChange[] {
    const changes: DeliveryChange[] = [];
    for (const documentId of this.#memory.changedBetween(fromRevision, toRevision)) {
      if (!subscription.documentIds.includes(documentId)) continue;
      // A revoked document contributes no content to the batch, and the batch is
      // judged as the subscriber execution rather than as the host.
      if (!this.#isReadableFor(subscription.executionId, documentId)) continue;
      // A document absent from the newest revision was deleted; one filtered out
      // by its own policy at that revision was not. Reporting the second as
      // `deleted` would both lie and disclose that the document changed, which is
      // the tombstone `docs/memory.md` §Memory Subscription forbids: "Revoked
      // documents contribute no content."
      if (!this.#memory.hasDocumentAt(documentId, toRevision)) {
        // The pair is judged at the revision the document was deleted from: a
        // tombstone is a displayed fact about a document, and "both sides of each
        // displayed diff require access". A document the reader could not read at
        // that revision leaves no content and no tombstone.
        if (this.#isReadableFor(subscription.executionId, documentId, fromRevision)) {
          changes.push({ documentId, deleted: true });
        }
        continue;
      }
      const document = this.#memory
        .documentsAt(toRevision, (id, revision) => this.#isReadableFor(subscription.executionId, id, revision))
        .get(documentId);
      if (document === undefined) continue;
      // Both sides require access. The earlier side is the one this subscription
      // was positioned at; an unreadable side means no diff is displayed, which is
      // the shape that cannot leak an unauthorized old version.
      // Both sides are checked at their own revision: an old side must satisfy the
      // policy that governed it, and a newly granted access may supply the current
      // content without exposing the older one. A refused old side is therefore not
      // an error — it means this change has no diff to display.
      const olderSideReadable = this.#isReadableFor(subscription.executionId, documentId, fromRevision);
      const diff = olderSideReadable
        ? this.#memory.diff({
            documentId,
            fromRevision,
            toRevision,
            authorizeFrom: (id) => this.#isReadableFor(subscription.executionId, id, fromRevision),
            authorizeTo: (id) => this.#isReadableFor(subscription.executionId, id, toRevision),
          })
        : undefined;
      changes.push({
        documentId,
        markdown: document.markdown,
        deleted: false,
        ...(diff?.changed === true ? { unified: diff.unified } : {}),
      });
    }
    return changes;
  }
}
