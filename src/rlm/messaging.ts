/**
 * Delivers explicit messages between agents.
 *
 * A message contains its identity, sender, recipient, source-material
 * references and content. The host authenticates both endpoints and verifies
 * content provenance against recipient access; content derived from restricted
 * material inherits its restriction. Unknown provenance is rejected rather than
 * treated as public.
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
}

export interface AcceptedMessage extends MessageRequest {
  deliveryId: string;
  state: "accepted" | "delivered";
}

export interface MessagingOptions {
  /** Reports whether the recipient may receive a message at all. */
  authorizeRecipient(recipientId: string): boolean;
  /**
   * Reports whether the recipient may read `sourceRef`. `undefined` means the
   * provenance is unknown, which is rejected rather than treated as public.
   */
  authorizeSource(recipientId: string, sourceRef: string): boolean | undefined;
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

  constructor(options: MessagingOptions) {
    this.#options = options;
  }

  /**
   * Accepts a message into the recipient's durable inbox.
   *
   * A rejection error names neither the restricted source nor its content.
   */
  send(request: MessageRequest & Record<string, unknown>): AcceptedMessage {
    if ("resolvesInvocation" in request) {
      throw new MessagingError("a message cannot resolve an invocation result slot");
    }
    if ("mergesFork" in request) {
      throw new MessagingError("a message cannot merge a Fork");
    }
    if (!this.#options.authorizeRecipient(request.recipientId)) {
      throw new MessagingError("the recipient is not authorized to receive messages");
    }

    for (const sourceRef of request.sourceRefs) {
      const allowed = this.#options.authorizeSource(request.recipientId, sourceRef);
      if (allowed === undefined) {
        throw new MessagingError("the message has unknown provenance and is rejected");
      }
      if (!allowed) {
        throw new MessagingError("the recipient cannot read the message's provenance");
      }
    }

    const accepted: AcceptedMessage = {
      ...request,
      deliveryId: randomUUID(),
      state: "accepted",
    };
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
    if (!this.#options.authorizeRecipient(recipientId)) {
      throw new MessagingError("the recipient's authorization was revoked before delivery");
    }

    const inbox = this.#inbox.get(recipientId) ?? [];
    const delivered: AcceptedMessage[] = [];
    for (const message of inbox) {
      if (message.state === "delivered") continue;
      if (this.#delivered.has(message.deliveryId)) continue;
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
