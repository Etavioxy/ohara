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
}

export class MessagingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessagingError";
  }
}

export class Messaging {
  readonly #options: MessagingOptions;
  readonly #inbox = new Map<string, AcceptedMessage[]>();
  readonly #delivered = new Set<string>();
  readonly #acceptedMessageIds = new Set<string>();

  constructor(options: MessagingOptions) {
    this.#options = options;
  }

  /**
   * Accepts a message into the recipient's durable inbox.
   *
   * Both endpoints are authenticated, the provenance is checked, and a rejection
   * error names neither the restricted source nor its content.
   */
  send(request: MessageRequest & Record<string, unknown>): AcceptedMessage {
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
    if (this.#acceptedMessageIds.has(request.messageId)) {
      throw new MessagingError(`the messageId ${request.messageId} was already accepted`);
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
    this.#acceptedMessageIds.add(request.messageId);
    const inbox = this.#inbox.get(request.recipientId) ?? [];
    inbox.push(accepted);
    this.#inbox.set(request.recipientId, inbox);
    return accepted;
  }

  /**
   * Delivers accepted messages at a settled input boundary.
   *
   * Delivery IDs prevent duplicate injection, and recipient authorization is
   * checked again here.
   */
  deliver(recipientId: string, options: { atSettledBoundary: boolean }): AcceptedMessage[] {
    if (!options.atSettledBoundary) return [];

    const inbox = this.#inbox.get(recipientId) ?? [];
    const delivered: AcceptedMessage[] = [];
    for (const message of inbox) {
      if (message.state === "delivered") continue;
      if (this.#delivered.has(message.deliveryId)) continue;
      // Both endpoints are rechecked per message. `docs/rlm-runtime.md` §Agent
      // Messaging: "The host authenticates both endpoints ... Recipient
      // authorization is checked again at delivery." A sender that was live when
      // it wrote the message may be gone by the time it is delivered, and a
      // message from an execution the host no longer knows is not one it can
      // attribute.
      if (!this.#options.authenticateSender(message.senderId)) continue;
      if (!this.#options.authorizeRecipient(message.senderId, recipientId)) continue;
      message.state = "delivered";
      this.#delivered.add(message.deliveryId);
      delivered.push(message);
    }
    return delivered;
  }

  /** Messages still waiting for a settled boundary. */
  pending(recipientId: string): AcceptedMessage[] {
    return (this.#inbox.get(recipientId) ?? []).filter((message) => message.state === "accepted");
  }
}
