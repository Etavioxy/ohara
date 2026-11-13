import { describe, expect, it } from "vitest";
import { Messaging } from "../../../src/rlm/messaging.js";

describe("Messaging", () => {
  it("accepts a message with identity, endpoints and source references", () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => true,
    });

    const accepted = messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/visa?revision=1"],
      content: "the family route needs a separate application",
    });

    expect(accepted.state).toBe("accepted");
  });

  it("rejects a message whose provenance the recipient cannot read", () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: (_recipient, sourceRef) => !sourceRef.includes("restricted"),
    });

    expect(() =>
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/restricted?revision=1"],
        content: "leak",
      }),
    ).toThrow(/provenance/);
  });

  it("rejects an unknown provenance rather than treating it as public", () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => undefined,
    });

    expect(() =>
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/unknown?revision=1"],
        content: "x",
      }),
    ).toThrow(/unknown provenance/);
  });

  it("delivers at a settled input boundary without interrupting a tool call", () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true });
    messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      content: "progress",
    });

    expect(messaging.deliver("agent-2", { atSettledBoundary: false })).toHaveLength(0);
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(1);
  });

  it("prevents duplicate injection through the delivery ID", () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true });
    messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      content: "progress",
    });

    const first = messaging.deliver("agent-2", { atSettledBoundary: true });
    const second = messaging.deliver("agent-2", { atSettledBoundary: true });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it("cannot resolve an invocation result slot or merge a fork", () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true });

    expect(() =>
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: [],
        content: "x",
        resolvesInvocation: "invocation-1",
      } as never),
    ).toThrow(/result slot/);
  });

  it("rechecks recipient authorization at delivery", () => {
    let allowed = true;
    const messaging = new Messaging({
      authorizeRecipient: () => allowed,
      authorizeSource: () => true,
    });
    messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      content: "x",
    });

    allowed = false;

    expect(() => messaging.deliver("agent-2", { atSettledBoundary: true })).toThrow(/authorization/);
  });

  it("exposes no restricted source content in a rejection error", () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => false,
    });

    let message = "";
    try {
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/secret-salary?revision=1"],
        content: "the salary is 200k",
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toContain("200k");
    expect(message).not.toContain("secret-salary");
  });
});
