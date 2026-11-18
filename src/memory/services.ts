/**
 * Builds the Memory services over one repository.
 *
 * The store, the link index and the subscription set are one unit: a document
 * written through the store is navigable through the link index and delivered to
 * a subscription, because all three read the same repository. Building them
 * together is what keeps that true — a caller that constructed them separately
 * could point the link index at a different store.
 */

import { MemoryStore } from "./store.js";
import { MemoryLinks } from "./links.js";
import {
  MemorySubscriptions,
  type SubscriberAuthorization,
  type SubscriptionStore,
} from "./subscriptions.js";

export interface MemoryServicesOptions {
  /** Where the Memory repository lives. */
  repositoryDirectory: string;
  /** Current authorization for a document; denial and unavailability look alike. */
  authorize(documentId: string, repositoryRevision?: string): boolean;
  /**
   * The durable store a subscription set writes through.
   *
   * `docs/storage.md` declares `subscriptions`; a position that lived only in a
   * process would be lost on restart, and the contract requires a paused
   * subscription to resume from its retained position.
   */
  subscriptionStore?: SubscriptionStore;
  /**
   * Authorizes a document revision for the executing subscriber.
   *
   * `docs/storage.md` §Policies: "Effective access intersects the resource grant
   * with execution scope. User access authenticated by the host and Agent identities
   * are distinct." A delivered batch is content an execution receives, so it is
   * judged as that execution rather than as the host whose callback the store holds.
   */
  subscriberAuthority?: SubscriberAuthorization;
}

/**
 * The shared Memory collection's policy: `docs/memory.md` §Access Interface —
 * "An absent `policyRef` means ordinary shared Memory, still subject to
 * execution scope" — so a principal the collection grants may read and write
 * its documents.
 */
export const MEMORY_POLICY_REF = "ohara://policy/memory?revision=1";
export const MEMORY_RESOURCE = "memory";

export interface MemoryServices {
  store: MemoryStore;
  /**
   * A document's own policy at the latest published revision, if it carries one.
   *
   * Exposed on the shared unit because the authorization callback is built beside
   * it: `docs/memory.md` §Access Interface has the Identity Gate check a document's
   * policy beside the collection grant, and only the store knows which policy a
   * document names.
   */
  policyOf(documentId: string, repositoryRevision?: string): string | undefined;
  links: MemoryLinks;
  subscriptions: MemorySubscriptions;
}

export function buildMemoryServices(options: MemoryServicesOptions): MemoryServices {
  const store = new MemoryStore({
    repositoryDirectory: options.repositoryDirectory,
    authorize: options.authorize,
  });
  return {
    store,
    policyOf: (documentId, repositoryRevision) => store.policyOf(documentId, repositoryRevision),
    links: new MemoryLinks(store),
    subscriptions: new MemorySubscriptions(store, options.subscriptionStore, options.subscriberAuthority),
  };
}
