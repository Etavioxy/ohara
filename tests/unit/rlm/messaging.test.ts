import { describe, expect, it } from "vitest";
import { Messaging } from "../../../src/rlm/messaging.js";
import { testInbox } from "../../support/test-inbox.js";

describe("Messaging", async () => {
  it("accepts a message with identity, endpoints and source references", async () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox: testInbox(),
    });

    const accepted = await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/visa?revision=1"],
      content: "the family route needs a separate application",
    });

    expect(accepted.state).toBe("accepted");
  });

  it("rejects a message whose provenance the recipient cannot read", async () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: (_recipient, sourceRef) => !sourceRef.includes("restricted"),
      authenticateSender: () => true,
      inbox: testInbox(),
    });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/restricted?revision=1"],
        content: "leak",
      }),
    ).rejects.toThrow(/provenance/);
  });

  it("rejects an unknown provenance rather than treating it as public", async () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => undefined,
      authenticateSender: () => true,
      inbox: testInbox(),
    });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/unknown?revision=1"],
        content: "x",
      }),
    ).rejects.toThrow(/unknown provenance/);
  });

  it("delivers at a settled input boundary without interrupting a tool call", async () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true, authenticateSender: () => true, inbox: testInbox() });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    expect(messaging.deliver("agent-2", { atSettledBoundary: false })).toHaveLength(0);
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(1);
  });

  it("prevents duplicate injection through the delivery ID", async () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true, authenticateSender: () => true, inbox: testInbox() });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    const first = messaging.deliver("agent-2", { atSettledBoundary: true });
    messaging.confirmDelivered(first.map((message) => message.deliveryId));
    const second = messaging.deliver("agent-2", { atSettledBoundary: true });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it("does not deliver a message whose source access was revoked", async () => {
    // `docs/storage.md` §Policies: "evaluation resolves their current revisions,
    // so revocation propagates to derived content." A source the recipient could
    // read at acceptance may be revoked by the time the settled boundary
    // arrives, and the message content derives from it.
    let readable = true;
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => readable,
      authenticateSender: () => true,
      inbox: testInbox(),
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/visa?revision=1"],
      content: "progress",
    });

    readable = false;

    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(0);
  });

  it("does not deliver a message whose derivation was revoked", async () => {
    let readable = true;
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => readable,
      authenticateSender: () => true,
      inbox: testInbox(),
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivedFrom: ["ohara://probe/other?revision=1"],
      content: "progress",
    });

    readable = false;

    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(0);
  });

  it("leaves a revoked message pending rather than consuming it", async () => {
    // The refusal is the current policy's answer, not the message's death: a
    // recipient whose access is re-granted receives the message at a later
    // settled boundary instead of losing it.
    let readable = true;
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => readable,
      authenticateSender: () => true,
      inbox: testInbox(),
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/visa?revision=1"],
      content: "progress",
    });

    readable = false;
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(0);

    readable = true;
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(1);
  });

  it("writes an accepted message to the inbox before reporting it accepted", async () => {
    // `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
    // recipient inbox." An acceptance that reached the caller but not the inbox
    // is a message the host reported as taken and then lost.
    const inbox = testInbox();
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox,
    });

    const accepted = await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    expect(inbox.recorded).toEqual([accepted]);
  });

  it("reads the waiting messages from the inbox rather than from memory", async () => {
    // A second service over the same inbox is what a restart looks like: the
    // messages it delivers are the ones the first process accepted.
    const inbox = testInbox();
    const options = {
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox,
    };
    await new Messaging(options).send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    const afterRestart = new Messaging(options);

    expect(afterRestart.pending("agent-2")).toHaveLength(1);
    expect(afterRestart.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(1);
  });

  it("leaves a claimed delivery pending until the injection is confirmed", async () => {
    // `docs/rlm-runtime.md` §Agent Messaging: messages are "delivered at a
    // settled input boundary". The boundary's delivery is the claim; the row is
    // consumed only once the injection is accepted, so a follow-up that fails
    // leaves the message waiting instead of losing it.
    const inbox = testInbox();
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox,
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    const claimed = messaging.deliver("agent-2", { atSettledBoundary: true });

    expect(claimed).toHaveLength(1);
    expect(messaging.pending("agent-2")).toHaveLength(1);

    messaging.confirmDelivered(claimed.map((message) => message.deliveryId));

    expect(messaging.pending("agent-2")).toHaveLength(0);
    expect(inbox.delivered).toEqual([claimed[0]?.deliveryId]);
  });

  it("re-claims a delivery whose injection was never confirmed", async () => {
    const inbox = testInbox();
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox,
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    messaging.deliver("agent-2", { atSettledBoundary: true });

    // The claim was never confirmed, so the next boundary hands the same
    // message back: an injection that never happened is not a delivery.
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toHaveLength(1);
  });

  it("cannot resolve an invocation result slot or merge a fork", async () => {
    const messaging = new Messaging({ authorizeRecipient: () => true, authorizeSource: () => true, authenticateSender: () => true, inbox: testInbox() });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: [],
        derivesFromNothing: true,
        content: "x",
        resolvesInvocation: "invocation-1",
      } as never),
    ).rejects.toThrow(/result slot/);
  });

  it("rechecks recipient authorization at delivery and withholds the message", async () => {
    let allowed = true;
    const messaging = new Messaging({
      authorizeRecipient: () => allowed,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox: testInbox(),
    });
    await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "x",
    });

    allowed = false;

    // The delegation that admitted the message can be withdrawn while it waits.
    // The message is withheld rather than delivered, and the rest of the inbox
    // is not failed with it: one revoked sender must not block another's mail.
    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toEqual([]);
    expect(messaging.pending("agent-2")).toHaveLength(1);
  });

  it("delivers the messages whose sender is still authorized when another's is not", async () => {
    const allowed = new Set(["agent-1", "agent-3"]);
    const messaging = new Messaging({
      authorizeRecipient: (senderId) => allowed.has(senderId),
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox: testInbox(),
    });
    for (const [messageId, senderId] of [["message-1", "agent-1"], ["message-2", "agent-3"]] as const) {
      // Awaiting each acceptance keeps a refused send a test failure: the inbox
      // here records synchronously, so an un-awaited rejection escapes as an
      // unhandled error that the run reports but does not fail this check.
      await messaging.send({
        messageId, senderId, recipientId: "agent-2",
        sourceRefs: [], derivesFromNothing: true, content: "x",
      });
    }

    // One sender's delegation is withdrawn while both messages wait.
    allowed.delete("agent-3");

    const delivered = messaging.deliver("agent-2", { atSettledBoundary: true });

    expect(delivered.map((message) => message.messageId)).toEqual(["message-1"]);
  });

  it("reauthenticates the sender at delivery", async () => {
    // `docs/rlm-runtime.md` §Agent Messaging: "The host authenticates both
    // endpoints ... Recipient authorization is checked again at delivery." A
    // sender that was live when it wrote the message may be gone by the time it
    // is delivered, and a message from an execution the host no longer knows is
    // not one it can attribute.
    const live = new Set(["agent-1"]);
    const messaging = new Messaging({
      authenticateSender: (senderId) => live.has(senderId),
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      inbox: testInbox(),
    });
    await messaging.send({
      messageId: "message-1", senderId: "agent-1", recipientId: "agent-2",
      sourceRefs: [], derivesFromNothing: true, content: "x",
    });

    live.delete("agent-1");

    expect(messaging.deliver("agent-2", { atSettledBoundary: true })).toEqual([]);
  });

  it("exposes no restricted source content in a rejection error", async () => {
    const messaging = new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: () => false,
      authenticateSender: () => true,
      inbox: testInbox(),
    });

    let message = "";
    try {
      // `await` is load-bearing: an un-awaited rejection escapes this `try`, so
      // `message` stays empty and both assertions below hold without the send
      // ever being refused.
      await messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/secret-salary?revision=1"],
        content: "the salary is 200k",
      });
    } catch (error) {
      message = (error as Error).message;
    }

    // The refusal itself must exist, or "the error names nothing" is vacuous.
    expect(message).not.toBe("");
    expect(message).not.toContain("200k");
    expect(message).not.toContain("secret-salary");
  });
});

describe("Messaging sender authentication", async () => {
  function messagingWith(options: {
    authenticatedSenders: string[];
    authenticateSender?: (senderId: string) => boolean;
    authorizeSource?: (recipient: string, source: string) => boolean | undefined;
  }): Messaging {
    return new Messaging({
      authorizeRecipient: () => true,
      authorizeSource: options.authorizeSource ?? (() => true),
      authenticateSender: options.authenticateSender ?? ((senderId) => options.authenticatedSenders.includes(senderId)),
      inbox: testInbox(),
    });
  }

  it("authenticates the sender before it accepts the message", async () => {
    // The recipient is authorized and the provenance is readable, so nothing
    // else in the check would refuse a message claiming to be from an execution
    // that does not exist.
    const messaging = messagingWith({ authenticatedSenders: [] });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-impersonated",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/visa?revision=1"],
        content: "x",
      }),
    ).rejects.toThrow(/sender/);
  });

  it("rejects a message with no source references", async () => {
    // An empty source list passes every per-source check, so content derived
    // from restricted material travels with no provenance at all.
    const messaging = messagingWith({ authenticatedSenders: ["agent-1"] });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: [],
        content: "the salary is 200k",
      }),
    ).rejects.toThrow(/provenance/);
  });

  it("refuses a message whose content names material outside its sources", async () => {
    // The readable source is public, so the per-source check on it passes; the
    // content was actually derived from a restricted reference. Without the
    // derivation check a sender satisfies the rule with one harmless reference
    // and sends anything.
    const messaging = messagingWith({
      authenticatedSenders: ["agent-1"],
      authorizeSource: (_recipient, sourceRef) => !sourceRef.includes("restricted"),
    });

    await expect(
      messaging.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: ["ohara://probe/public?revision=1"],
        content: "x",
        derivedFrom: ["ohara://probe/restricted?revision=1"],
      } as never),
    ).rejects.toThrow(/derived/);
  });

  it("accepts a message whose derivation the recipient can read", async () => {
    // The same shape without the restriction is a legitimate disclosure: the
    // check is about access, not about naming a second reference.
    const messaging = messagingWith({ authenticatedSenders: ["agent-1"] });

    const accepted = await messaging.send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/public?revision=1"],
      content: "x",
      derivedFrom: ["ohara://probe/other-public?revision=1"],
    } as never);

    expect(accepted.state).toBe("accepted");
  });

  it("refuses a duplicate message ID rather than injecting it twice", async () => {
    const messaging = messagingWith({ authenticatedSenders: ["agent-1"] });
    const request = {
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: ["ohara://probe/visa?revision=1"],
      content: "progress",
    };

    await messaging.send(request);

    await expect(messaging.send(request)).rejects.toThrow(/messageId/);
  });

  it("refuses a duplicate message ID after a restart", async () => {
    // The refusal is the inbox's, not this service's: a set of accepted IDs
    // held by the service would restart from nothing, while the inbox is
    // durable, so the identity a second process sends is checked against the
    // same records the first process wrote.
    const options = {
      authorizeRecipient: () => true,
      authorizeSource: () => true,
      authenticateSender: () => true,
      inbox: testInbox(),
    };
    await new Messaging(options).send({
      messageId: "message-1",
      senderId: "agent-1",
      recipientId: "agent-2",
      sourceRefs: [],
      derivesFromNothing: true,
      content: "progress",
    });

    const afterRestart = new Messaging(options);

    await expect(
      afterRestart.send({
        messageId: "message-1",
        senderId: "agent-1",
        recipientId: "agent-2",
        sourceRefs: [],
        derivesFromNothing: true,
        content: "progress",
      }),
    ).rejects.toThrow(/messageId/);
  });
});
