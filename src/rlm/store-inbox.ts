/**
 * The durable recipient inbox over the execution store.
 *
 * `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
 * recipient inbox and are delivered at a settled input boundary ... Delivery
 * IDs prevent duplicate injection." The row is keyed by the message identity,
 * so the store's primary key refuses a repeated send — the deduplication lives
 * where the message lives, not in a set this process would restart from
 * nothing — and the identity a recipient reads back is the sender's, not a
 * per-acceptance receipt.
 *
 * The adapter lives beside the runtime rather than in the composition root:
 * the identity rules it enforces are the messaging port's, and a second copy
 * of them in the CLI would drift from the port.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRecordReference } from "./invocation-result.js";
import { MessagingError, type AcceptedMessage, type MessageInbox } from "./messaging.js";
import type { InboxRow } from "../storage/execution-store.js";

/** The store surface the inbox needs; the execution store satisfies it. */
export interface MessageInboxStore {
  recordInboxEntry(row: InboxRow): void;
  readInbox(recipientId: string): InboxRow[];
  markInboxDelivered(id: string, nativeInputEntryId?: string): void;
  readRecordLocator(id: string, revision: string): string | undefined;
}

export interface StoreInboxOptions {
  store: MessageInboxStore;
  /** The root the payload references resolve against. */
  dataRoot: string;
  /**
   * Publishes the message body as a record before the row is written. The
   * publication is awaited, so an acceptance never names a payload that does
   * not exist yet; a publish that fails fails the acceptance.
   */
  publishPayload(message: AcceptedMessage, payloadRef: string): void | Promise<void>;
}

/** Reports whether the store refused the row because its identity is present. */
function isDuplicateIdentity(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("code" in error && typeof error.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
    return true;
  }
  return error.message.includes("UNIQUE constraint failed");
}

/** The content a payload reference resolves to, or `undefined` when it names nothing readable. */
function readContent(store: MessageInboxStore, dataRoot: string, payloadRef: string): string | undefined {
  const parsed = parseRecordReference(payloadRef);
  if (parsed === undefined) return undefined;
  const locator = store.readRecordLocator(parsed.id, parsed.revision);
  if (locator === undefined) return undefined;
  try {
    return readFileSync(join(dataRoot, locator), "utf8");
  } catch {
    return undefined;
  }
}

export function storeInbox(options: StoreInboxOptions): MessageInbox {
  return {
    record: async (message) => {
      const payloadRef = `ohara://message/${message.messageId}?revision=1`;
      // The payload is durable before the row exists: an acceptance whose
      // content cannot be delivered is the loss the durable inbox exists to
      // prevent.
      await options.publishPayload(message, payloadRef);
      try {
        options.store.recordInboxEntry({
          id: message.messageId,
          recipientId: message.recipientId,
          senderId: message.senderId,
          kind: "message",
          payloadRef,
          sourceRefs: message.sourceRefs,
          derivedFrom: message.derivedFrom ?? [],
          state: "accepted",
        });
      } catch (error) {
        if (isDuplicateIdentity(error)) {
          throw new MessagingError(`the messageId ${message.messageId} was already accepted`);
        }
        throw error;
      }
    },
    waiting: (recipientId) =>
      options.store
        .readInbox(recipientId)
        .filter((row) => row.state === "accepted")
        // A payload that does not resolve is not an intentionally empty
        // message: claiming it would hand the recipient a blank body
        // indistinguishable from one the sender wrote. The row stays pending,
        // inspectable, until its payload is readable.
        .map((row) => ({ row, content: readContent(options.store, options.dataRoot, row.payloadRef) }))
        .filter((entry): entry is { row: InboxRow; content: string } => entry.content !== undefined)
        .map(({ row, content }) => ({
          messageId: row.id,
          senderId: row.senderId ?? "",
          recipientId: row.recipientId,
          sourceRefs: row.sourceRefs,
          // The derivation the delivery recheck resolves is the one the row
          // carried: a wider `derivedFrom` survives the restart with the row.
          ...(row.derivedFrom.length === 0 ? {} : { derivedFrom: row.derivedFrom }),
          content,
          deliveryId: row.id,
          state: "accepted" as const,
        })),
    markDelivered: (deliveryId) => options.store.markInboxDelivered(deliveryId),
  };
}
