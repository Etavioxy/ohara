import { describe, expect, it } from "vitest";
import { MemoryStore } from "../../../src/memory/store.js";
import { MemorySubscriptions } from "../../../src/memory/subscriptions.js";

async function seeded(): Promise<MemoryStore> {
  const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => true });
  await memory.change({
    requestId: "request-1",
    expectedRepositoryRevision: "0",
    edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
    rationale: "seed",
  });
  return memory;
}

describe("MemorySubscriptions", () => {
  it("records the subscriber, selected documents, delivered position and enabled state", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);

    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    expect(subscription).toMatchObject({
      executionId: "execution-1",
      documentIds: ["doc-1"],
      enabled: true,
      deliveredRevision: memory.currentRevision(),
    });
  });

  it("delivers an authorized difference batch at wake-up rather than interrupting", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nprefers flights" }],
      rationale: "change",
    });

    const batch = subscriptions.deliver(subscription.subscriptionId);

    expect(batch?.changes).toHaveLength(1);
    expect(batch?.changes[0]?.documentId).toBe("doc-1");
  });

  it("returns an empty batch and advances the position when nothing readable changed", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    const batch = subscriptions.deliver(subscription.subscriptionId);

    expect(batch?.changes).toEqual([]);
    expect(batch?.fromRevision).toBe(batch?.toRevision);
  });

  it("advances the cursor only after the corresponding native input is durably observed", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nprefers flights" }],
      rationale: "change",
    });
    const batch = subscriptions.deliver(subscription.subscriptionId)!;

    subscriptions.acknowledge(batch.deliveryId, { nativeInputObserved: false });
    expect(subscriptions.positionOf(subscription.subscriptionId)).toBe(subscription.deliveredRevision);

    subscriptions.acknowledge(batch.deliveryId, { nativeInputObserved: true });
    expect(subscriptions.positionOf(subscription.subscriptionId)).toBe(batch.toRevision);
  });

  it("does not duplicate a batch merely because a viewer disconnected", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nprefers flights" }],
      rationale: "change",
    });
    const batch = subscriptions.deliver(subscription.subscriptionId)!;
    subscriptions.acknowledge(batch.deliveryId, { nativeInputObserved: true });

    const again = subscriptions.deliver(subscription.subscriptionId);

    expect(again?.changes).toEqual([]);
  });

  it("contributes no content from a revoked document", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: "/tmp/memory", authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel" }],
      rationale: "seed",
    });
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nsecret" }],
      rationale: "change",
    });

    allowed = false;

    const batch = subscriptions.deliver(subscription.subscriptionId);

    expect(batch?.changes).toEqual([]);
  });

  it("retains the position while paused and resumes from it", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const position = subscriptions.positionOf(subscription.subscriptionId);

    subscriptions.pause(subscription.subscriptionId);
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nprefers flights" }],
      rationale: "change",
    });
    expect(subscriptions.deliver(subscription.subscriptionId)).toBeUndefined();

    subscriptions.resume(subscription.subscriptionId);
    const batch = subscriptions.deliver(subscription.subscriptionId);

    expect(batch?.fromRevision).toBe(position);
    expect(batch?.changes).toHaveLength(1);
  });

  it("does not create a subscription when supplying a recovery batch", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory);

    const batch = subscriptions.recoveryBatch({ executionId: "execution-1", fromRevision: "0" });

    expect(batch.changes.length).toBeGreaterThan(0);
    expect(subscriptions.all()).toHaveLength(0);
  });
});
