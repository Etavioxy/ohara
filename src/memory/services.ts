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
import { MemorySubscriptions } from "./subscriptions.js";

export interface MemoryServicesOptions {
  /** Where the Memory repository lives. */
  repositoryDirectory: string;
  /** Current authorization for a document; denial and unavailability look alike. */
  authorize(documentId: string, repositoryRevision?: string): boolean;
}

export interface MemoryServices {
  store: MemoryStore;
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
    links: new MemoryLinks(store),
    subscriptions: new MemorySubscriptions(store),
  };
}
