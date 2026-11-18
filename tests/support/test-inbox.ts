/**
 * An in-memory inbox for tests that exercise messaging without a store.
 *
 * The production inbox is the store's `inbox` table; this one keeps the same
 * three questions — record, wait, mark delivered — so a test asserts the
 * delivery rules rather than the storage engine.
 */

import { MessagingError, type AcceptedMessage, type MessageInbox } from "../../src/rlm/messaging.js";

export interface TestInbox extends MessageInbox {
  /** Every message recorded, in acceptance order. */
  readonly recorded: AcceptedMessage[];
  /** The delivery IDs marked consumed. */
  readonly delivered: string[];
}

export function testInbox(): TestInbox {
  const recorded: AcceptedMessage[] = [];
  const delivered: string[] = [];
  return {
    recorded,
    delivered,
    record: (message) => {
      // The port refuses a repeated message identity, so a duplicate cannot be
      // accepted twice; the store's primary key is the production refusal.
      if (recorded.some((existing) => existing.messageId === message.messageId)) {
        throw new MessagingError(`the messageId ${message.messageId} was already accepted`);
      }
      recorded.push(message);
    },
    waiting: (recipientId) =>
      recorded.filter((message) => message.recipientId === recipientId && !delivered.includes(message.deliveryId)),
    markDelivered: (deliveryId) => {
      delivered.push(deliveryId);
    },
  };
}
