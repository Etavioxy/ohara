/**
 * Delivers explicit messages between agents.
 *
 * A message contains its identity, sender, recipient, source-material
 * references and content. The host authenticates both endpoints and verifies
 * content provenance against recipient access; content derived from restricted
 * material inherits its restriction. Unknown provenance is rejected rather than
 * treated as public.
 *
 * An empty source list is not a statement that the content derives from nothing.
 * Leaving it out would make `sourceRefs: []` a way to pass every per-source
 * check, so a sender states that it derives from no retained material explicitly,
 * and a message that states neither is rejected as unknown provenance.
 *
 * Accepted messages enter a durable recipient inbox and are delivered at a
 * settled input boundary without interrupting a tool call. Messages cannot
 * resolve an invocation result slot or merge a Fork.
 */

import { randomUUID } from "node:crypto";

export interface MessageRequest {
  messageId: string;
  senderId: string;
  recipientId: string;
  sourceRefs: string[];
  content: string;
  /**
   * The references the content was derived from, when they are wider than what
   * the message carries as readable sources. Each is checked against the
   * recipient's access, so a message cannot name one readable source and derive
   * its content from a restricted one.
   */
  derivedFrom?: string[];
  /**
   * States that the content derives from no retained material at all.
   *
   * Required when `sourceRefs` is empty: an omitted list and a list that is
   * genuinely empty are the same value otherwise, and treating them alike lets a
   * sender disclose derived content with nothing to check.
   */
  derivesFromNothing?: boolean;
}

export interface AcceptedMessage extends MessageRequest {
  deliveryId: string;
  state: "accepted" | "delivered";
}

/**
 * The durable inbox a message is accepted into.
 *
 * `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
 * recipient inbox and are delivered at a settled input boundary." An inbox that
 * lived only in this process would lose every accepted message on restart, and
 * the delivery deduplication would restart from nothing.
 *
 * The port is required rather than optional: an optional store is skipped by
 * every caller that omits it, and a message accepted into no inbox is exactly
 * the loss the contract forbids.
 */
export interface MessageInbox {
  /**
   * Writes an accepted message before the sender is told it was accepted, and
   * refuses a message identity that is already recorded, so a repeated send
   * cannot be accepted twice.
   *
   * The refusal is the deduplication: a set of accepted IDs held by this
   * service would restart from nothing, while the inbox is durable, so the
   * identity check lives where the message lives. The write is awaited, so an
   * acceptance whose payload could not be made durable is a failed send rather
   * than a row whose content cannot be delivered.
   */
  record(message: AcceptedMessage): void | Promise<void>;
  /** The messages waiting for a recipient, in acceptance order. */
  waiting(recipientId: string): AcceptedMessage[];
  /** Marks one delivery as consumed, so a restart does not deliver it twice. */
  markDelivered(deliveryId: string): void;
}

export interface MessagingOptions {
  /**
   * Reports whether `senderId` may send to `recipientId`.
   *
   * `docs/tool-execution.md` §Capability enforcement: a scope carries
   * `messageRecipientIds`, and "Children may narrow delegation but cannot
   * enlarge it." The sender is therefore part of the question: authorizing by
   * the recipient's liveness alone would let any execution message any other,
   * which is the delegation the scope exists to bound.
   */
  authorizeRecipient(senderId: string, recipientId: string): boolean;
  /**
   * Reports whether the recipient may read `sourceRef`. `undefined` means the
   * provenance is unknown, which is rejected rather than treated as public.
   */
  authorizeSource(recipientId: string, sourceRef: string): boolean | undefined;
  /**
   * Reports whether the sender is an execution that exists and may send.
   *
   * Required, not optional: an optional check is skipped by every caller that
   * omits it, and an unauthenticated sender is exactly the endpoint the contract
   * says the host verifies.
   */
  authenticateSender(senderId: string): boolean;
  /**
   * The durable inbox accepted messages are written to.
   *
   * `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
   * recipient inbox." Required, not optional: a service constructed without one
   * would accept messages into memory and lose them on restart.
   */
  inbox: MessageInbox;
}

export class MessagingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessagingError";
  }
}

export class Messaging {
  readonly #options: MessagingOptions;

  constructor(options: MessagingOptions) {
    this.#options = options;
  }

  /**
   * Accepts a message into the recipient's durable inbox.
   *
   * Both endpoints are authenticated, the provenance is checked, and a rejection
   * error names neither the restricted source nor its content. The acceptance
   * completes only after the inbox holds the message durably: a payload that
   * could not be written fails the send instead of leaving an accepted row
   * whose content cannot be delivered.
   */
  async send(request: MessageRequest & Record<string, unknown>): Promise<AcceptedMessage> {
    if ("resolvesInvocation" in request) {
      throw new MessagingError("a message cannot resolve an invocation result slot");
    }
    if ("mergesFork" in request) {
      throw new MessagingError("a message cannot merge a Fork");
    }
    if (!this.#options.authenticateSender(request.senderId)) {
      throw new MessagingError("the sender is not an authenticated execution");
    }
    if (!this.#options.authorizeRecipient(request.senderId, request.recipientId)) {
      throw new MessagingError("the recipient is not authorized to receive messages");
    }
    if (request.sourceRefs.length === 0 && request.derivedFrom === undefined && request.derivesFromNothing !== true) {
      throw new MessagingError("the message has unknown provenance and is rejected");
    }

    for (const sourceRef of [...request.sourceRefs, ...(request.derivedFrom ?? [])]) {
      const allowed = this.#options.authorizeSource(request.recipientId, sourceRef);
      if (allowed === undefined) {
        throw new MessagingError("the message has unknown provenance and is rejected");
      }
      if (!allowed) {
        throw new MessagingError(
          request.derivedFrom?.includes(sourceRef) === true
            ? "the message content is derived from material the recipient cannot read"
            : "the recipient cannot read the message's provenance",
        );
      }
    }

    const accepted: AcceptedMessage = {
      ...request,
      deliveryId: randomUUID(),
      state: "accepted",
    };
    // Written before the sender is told the message was accepted: an acceptance
    // that reached the caller but not the inbox is a message the host reported
    // as taken and then lost. A repeated identity is refused by the inbox, so
    // the duplicate cannot be accepted twice.
    await this.#options.inbox.record(accepted);
    return accepted;
  }

  /**
   * Claims the accepted messages a settled boundary delivers.
   *
   * Both endpoints are rechecked per message, and the provenance is resolved
   * against current policy. The rows are not consumed here: the injection the
   * caller performs with the claimed messages is what turns a claim into a
   * delivery, and `confirmDelivered` records it once the injection is accepted.
   * A follow-up that fails leaves the messages waiting instead of losing them.
   */
  deliver(recipientId: string, options: { atSettledBoundary: boolean }): AcceptedMessage[] {
    if (!options.atSettledBoundary) return [];

    const waiting = this.#options.inbox.waiting(recipientId);
    const claimed: AcceptedMessage[] = [];
    for (const message of waiting) {
      // Both endpoints are rechecked per message. `docs/rlm-runtime.md` §Agent
      // Messaging: "The host authenticates both endpoints ... Recipient
      // authorization is checked again at delivery." A sender that was live when
      // it wrote the message may be gone by the time it is delivered, and a
      // message from an execution the host no longer knows is not one it can
      // attribute.
      if (!this.#options.authenticateSender(message.senderId)) continue;
      if (!this.#options.authorizeRecipient(message.senderId, recipientId)) continue;
      // The provenance is resolved against current policy, not the acceptance
      // snapshot: `docs/storage.md` §Policies — "evaluation resolves their
      // current revisions, so revocation propagates to derived content." A
      // source the recipient could read when the message was accepted may be
      // revoked by the time the settled boundary arrives, and the content
      // derives from it. The message stays pending rather than being consumed,
      // so a recipient whose access is re-granted receives it later.
      const derivationRefs = [...message.sourceRefs, ...(message.derivedFrom ?? [])];
      if (derivationRefs.some((sourceRef) => this.#options.authorizeSource(recipientId, sourceRef) !== true)) {
        continue;
      }
      claimed.push({ ...message, state: "delivered" });
    }
    return claimed;
  }

  /**
   * Records that the claimed messages were injected.
   *
   * `docs/rlm-runtime.md` §Agent Messaging: "Delivery IDs prevent duplicate
   * injection." The row is consumed once the injection is accepted, so a later
   * boundary does not hand the same message back; a claim that was never
   * confirmed stays pending and is claimed again.
   */
  confirmDelivered(deliveryIds: readonly string[]): void {
    for (const deliveryId of deliveryIds) {
      this.#options.inbox.markDelivered(deliveryId);
    }
  }

  /** Messages still waiting for a settled boundary. */
  pending(recipientId: string): AcceptedMessage[] {
    return this.#options.inbox.waiting(recipientId);
  }
}
