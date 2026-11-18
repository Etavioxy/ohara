import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../../../src/memory/store.js";
import { MemorySubscriptions } from "../../../src/memory/subscriptions.js";
import { buildMemoryServices } from "../../../src/memory/services.js";
import type { SubscriptionStore } from "../../../src/memory/subscriptions.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

/** Each store gets its own repository directory, so tests do not share history. */
const directories: string[] = [];
const stores: ExecutionStore[] = [];

function memoryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), "ohara-memory-sub-"));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  // Both halves are resources this fixture created: a handle left open keeps the
  // database file alive past the directory removal.
  await Promise.all(stores.splice(0).map((store) => store.close()));
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function seeded(): Promise<MemoryStore> {
  const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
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
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));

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
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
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

  it("returns an empty batch when a change is not readable, and advances only on acknowledgement", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel" }],
      rationale: "seed",
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    // A change happens, but the document becomes unreadable: the batch is empty
    // even though the revision moved.
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nsecret" }],
      rationale: "change",
    });
    allowed = false;

    const batch = subscriptions.deliver(subscription.subscriptionId)!;
    expect(batch.changes).toEqual([]);
    expect(batch.fromRevision).not.toBe(batch.toRevision);

    // Building the batch does not move the position; acknowledging it does.
    expect(subscriptions.positionOf(subscription.subscriptionId)).toBe(subscription.deliveredRevision);
    subscriptions.acknowledge(batch.deliveryId, { nativeInputObserved: true });
    expect(subscriptions.positionOf(subscription.subscriptionId)).toBe(batch.toRevision);
  });

  it("advances the cursor only after the corresponding native input is durably observed", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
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
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const current = await memory.read({ documentId: "doc-1" });
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: current.contentRef!, markdown: "# Travel\n\nprefers flights" }],
      rationale: "change",
    });
    const batch = subscriptions.deliver(subscription.subscriptionId)!;

    // A disconnected viewer never acknowledges, so the same range is delivered
    // again — and it must be the same batch, not a second identity for the same
    // difference.
    const again = subscriptions.deliver(subscription.subscriptionId)!;

    expect(again.deliveryId).toBe(batch.deliveryId);
    expect(again.changes).toEqual(batch.changes);
  });

  it("contributes no content from a revoked document", async () => {
    let allowed = true;
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => allowed });
    await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel" }],
      rationale: "seed",
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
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
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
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
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));

    const batch = subscriptions.recoveryBatch({ executionId: "execution-1", fromRevision: "0" });

    expect(batch.changes.length).toBeGreaterThan(0);
    expect(subscriptions.all()).toHaveLength(0);
  });

  it("removes a subscription when its owner unsubscribes", async () => {
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    subscriptions.unsubscribe(subscription.subscriptionId, "execution-1");

    // The subscription is gone: no further delivery, and a second unsubscribe
    // names what no longer exists.
    expect(subscriptions.deliver(subscription.subscriptionId)).toBeUndefined();
    expect(() => subscriptions.unsubscribe(subscription.subscriptionId, "execution-1")).toThrow(
      /unknown subscription/,
    );
  });

  it("refuses to remove another execution's subscription by id alone", async () => {
    // The authenticated identity is supplied by the host: removing a
    // subscription by ID alone would let any caller that learned the ID remove
    // another execution's subscription. The refusal does not say whether the
    // ID names anything.
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });

    expect(() => subscriptions.unsubscribe(subscription.subscriptionId, "execution-2")).toThrow(
      /unknown subscription/,
    );
    expect(subscriptions.deliver(subscription.subscriptionId)).toBeDefined();
    void subscription;
  });


  it("resumes from its retained position after a restart", async () => {
    // `docs/testing/verification.md` §Memory workspace: "A paused subscription
    // resumes from its retained position." `docs/storage.md` declares the
    // `subscriptions` table, so the position and the paused state are records a
    // restart reads rather than state a process happens to hold.
    const directory = memoryDirectory();
    const subscriptionDatabase = join(directory, "subscriptions");
    mkdirSync(subscriptionDatabase);
    const opened = await ExecutionStore.open(subscriptionDatabase);
    // The declared table references `executions`; a subscription in this fixture
    // belongs to an execution the host would have recorded.
    opened.run(
      `insert into executions (id, root_run_id, role, active_generation, state, revision)
       values (?, ?, ?, ?, ?, ?)`,
      "execution-1",
      "execution-1",
      "main",
      "1",
      "running",
      1,
    );
    opened.close();
    const subscriptionStore = new SubscriptionRecorder(subscriptionDatabase);
    const subscribers = (_executionId: string, documentId: string) => documentId === "doc-1";
    const first = buildMemoryServices({
      repositoryDirectory: directory,
      authorize: () => true,
      subscriptionStore,
      subscriberAuthority: subscribers,
    });
    await first.store.change({
      requestId: "seed",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "seed",
    });
    const subscription = first.subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    first.subscriptions.pause(subscription.subscriptionId);

    const second = buildMemoryServices({
      repositoryDirectory: directory,
      authorize: () => true,
      subscriptionStore,
      subscriberAuthority: subscribers,
    });

    // The subscription survives with the position it had reached and still
    // paused; resuming it delivers the changes recorded after that position.
    const restored = second.subscriptions.positionOf(subscription.subscriptionId);
    expect(restored).toBe(subscription.deliveredRevision);
    expect(
      second.subscriptions.all().find((candidate) => candidate.subscriptionId === subscription.subscriptionId)?.enabled,
    ).toBe(false);
    // A paused subscription is not delivering, which is the consequence of the
    // state a restart read back.
    expect(second.subscriptions.deliver(subscription.subscriptionId)).toBeUndefined();

    // Resuming after the restart continues from that position and delivers the
    // change recorded since it — the behaviour `verification.md` names, not only
    // the restored fields.
    const contentRef = (await second.store.read({ documentId: "doc-1" })).contentRef;
    await second.store.change({
      requestId: "request-after-restart",
      expectedRepositoryRevision: second.store.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "after restart",
    });
    second.subscriptions.resume(subscription.subscriptionId);
    const batch = second.subscriptions.deliver(subscription.subscriptionId)!;

    expect(batch.changes.map((change) => change.documentId)).toContain("doc-1");
  });

/**
 * The declared `subscriptions` table, over a real SQLite database.
 *
 * The repository directory is the Memory Git repository, which is not SQLite, so
 * this recorder keeps its own database beside it: the table the contract declares
 * is a store, not the repository.
 */
class SubscriptionRecorder implements SubscriptionStore {
  #store: ExecutionStore | undefined;

  constructor(readonly directory: string) {}

  query<T>(sql: string, ...parameters: unknown[]): T[] {
    return this.#open().query<T>(sql, ...parameters);
  }

  run(sql: string, ...parameters: unknown[]): unknown {
    return this.#open().run(sql, ...parameters);
  }

  #open(): ExecutionStore {
    // `openForReader` requires an existing database; the recorder creates one
    // through the asynchronous opener and caches it. The handle is tracked so the
    // file-wide cleanup closes it: a store this fixture opened is its resource.
    if (this.#store === undefined) {
      this.#store = ExecutionStore.openForReader(this.directory);
      stores.push(this.#store);
    }
    return this.#store;
  }
}

  it("carries a permitted difference with both authorized sides", () => {
    // `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
    // require access; newly granted access can supply current content without
    // exposing an unauthorized old version." A batch that only shipped the new
    // body has no diff to display and no way to withhold the old side.
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      authorize: () => true,
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));

    return (async () => {
      const first = await memory.change({
        requestId: "request-1",
        expectedRepositoryRevision: "0",
        edits: [{ documentId: "doc-1", markdown: "# One\n\nfirst body" }],
        rationale: "first",
      });
      const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
      subscriptions.pause(subscription.subscriptionId);
      subscriptions.resume(subscription.subscriptionId);
      await memory.change({
        requestId: "request-2",
        expectedRepositoryRevision: first.repositoryRevision,
        edits: [
          {
            documentId: "doc-1",
            expectedContentRef: (await memory.read({ documentId: "doc-1" })).contentRef,
            markdown: "# One\n\nsecond body",
          },
        ],
        rationale: "second",
      });

      const batch = subscriptions.deliver(subscription.subscriptionId)!;
      const change = batch.changes[0]!;
      // The difference itself, not only the current body.
      expect(change.unified).toContain("-first body");
      expect(change.unified).toContain("+second body");
      expect(change.documentId).toBe("doc-1");
    })();
  });

  it("authorizes each diff side at its own revision", async () => {
    // `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
    // require access; newly granted access can supply current content without
    // exposing an unauthorized old version." A callback that only receives the
    // document ID cannot tell the two sides apart, so it cannot withhold the old
    // one while supplying the new one.
    const seen: (string | undefined)[] = [];
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      // Writable and readable, except a read at the first revision: the older side
      // is the one this gate refuses.
      authorize: (documentId, revision) => {
        seen.push(revision);
        if (revision === undefined) return true;
        return !(documentId === "doc-1" && revision === oldRevision);
      },
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One\n\nfirst body" }],
      rationale: "first",
    });
    oldRevision = first.repositoryRevision;
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# One\n\nsecond body" }],
      rationale: "second",
    });

    const batch = subscriptions.deliver(subscription.subscriptionId)!;

    // Both sides were named: the old one refused, the newer one allowed, so the
    // batch carries the current content and no diff of the old side.
    expect(seen).toContain(first.repositoryRevision);
    expect(batch.changes[0]?.unified).toBeUndefined();
  });
  let oldRevision: string;

  it("does not report a policy-refused newer revision as a deletion", async () => {
    // `docs/memory.md` §Memory Subscription: "Revoked documents contribute no
    // content." That is not the same as "deleted": a tombstone would both lie about
    // what happened and disclose that the document changed at all.
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      authorize: (documentId, revision) => revision === undefined || revision !== newestRevision,
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "first",
    });
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    const second = await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });
    newestRevision = second.repositoryRevision;

    const batch = subscriptions.deliver(subscription.subscriptionId)!;

    // Nothing is delivered, and nothing claims a deletion.
    expect(batch.changes.some((change) => change.deleted)).toBe(false);
  });
  it("does not report a deletion the reader could not see the document in", () => {
    // `docs/memory.md` §Memory Subscription: "Both sides of each displayed diff
    // require access." A deleted document has no policy at the destination, so the
    // pair is judged at the revision it was deleted from; a tombstone for a document
    // the reader could not read would disclose that it existed and changed.
    const memory = new MemoryStore({
      repositoryDirectory: memoryDirectory(),
      // Writes allowed; reading at any revision of doc-1 refused.
      authorize: (documentId, revision) =>
        revision === undefined || !(documentId === "doc-1" && revision === deletedFromRevision),
    });
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId, revision) => memory.isReadable(documentId, revision));

    return (async () => {
      const first = await memory.change({
        requestId: "request-1",
        expectedRepositoryRevision: "0",
        edits: [{ documentId: "doc-1", markdown: "# One" }],
        rationale: "first",
      });
      deletedFromRevision = first.repositoryRevision;
      const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
      const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
      await memory.change({
        requestId: "request-2",
        expectedRepositoryRevision: first.repositoryRevision,
        edits: [{ documentId: "doc-1", expectedContentRef: contentRef, delete: true }],
        rationale: "delete",
      });

      const batch = subscriptions.deliver(subscription.subscriptionId)!;
      // No tombstone: the pair was not readable.
      expect(batch.changes).toEqual([]);
    })();
  });
  let newestRevision: string;
  let deletedFromRevision: string;

  it("authorizes a delivered batch as the subscriber execution, not as the host", async () => {
    // `docs/storage.md` §Policies: "Effective access intersects the resource grant
    // with execution scope. User access authenticated by the host and Agent
    // identities are distinct." A batch is content an execution receives, so a
    // subscriber authority that refuses must withhold the body even when the
    // store-wide (host) callback would allow it.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const seen: string[] = [];
    const subscriptions = new MemorySubscriptions(memory, undefined, (executionId, documentId) => {
      seen.push(executionId);
      return documentId !== "doc-1";
    });
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "first",
    });
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });

    const batch = subscriptions.deliver(subscription.subscriptionId)!;

    // The authority was consulted as the subscriber, and the body was withheld.
    expect(seen).toContain("execution-1");
    expect(batch.changes).toEqual([]);
  });
});

describe("MemorySubscriptions without a subscriber authority", () => {
  it("delivers nothing rather than judging a batch by the host's grants", async () => {
    // `docs/storage.md` §Policies: "Effective access intersects the resource grant
    // with execution scope. User access authenticated by the host and Agent
    // identities are distinct." With no authority, nothing can answer for an
    // execution — the store's own callback answers for the host — so a batch is not
    // delivered. Silently falling back would hand an execution the host's access.
    const memory = new MemoryStore({ repositoryDirectory: memoryDirectory(), authorize: () => true });
    const subscriptions = new MemorySubscriptions(memory);
    const first = await memory.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "first",
    });
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    await memory.change({
      requestId: "request-2",
      expectedRepositoryRevision: first.repositoryRevision,
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });

    expect(subscriptions.deliver(subscription.subscriptionId)?.changes).toEqual([]);
  });
});

describe("pending delivery reconciliation", () => {
  it("keeps a submitted batch across a restart so the host can reconcile it", async () => {
    // `docs/memory.md` §Memory Subscription: "On a crash between submission and
    // acknowledgment, the host reconciles that input before resending or advancing.
    // A batch cannot be lost through early cursor advancement or duplicated merely
    // because a viewer disconnected." A pending batch held only in the process
    // cannot be reconciled after one.
    const directory = memoryDirectory();
    const subscriptionDatabase = join(directory, "subscriptions.db");
    const openStore = async (): Promise<ExecutionStore> => {
      const opened = await ExecutionStore.open(subscriptionDatabase);
      opened.run(
        `insert or ignore into executions (id, root_run_id, role, active_generation, state, revision)
         values (?, ?, ?, ?, ?, ?)`,
        "execution-1",
        "execution-1",
        "main",
        "1",
        "running",
        1,
      );
      stores.push(opened);
      return opened;
    };

    const firstStore = await openStore();
    const memoryStore = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    await memoryStore.change({
      requestId: "seed",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "seed",
    });
    const subscriptions = new MemorySubscriptions(memoryStore, firstStore, () => true);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memoryStore.read({ documentId: "doc-1" })).contentRef;
    await memoryStore.change({
      requestId: "change-1",
      expectedRepositoryRevision: memoryStore.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });
    const batch = subscriptions.deliver(subscription.subscriptionId)!;
    expect(batch.changes).toHaveLength(1);
    await firstStore.close();

    // A restart before acknowledgement still knows the batch it submitted.
    const secondStore = await openStore();
    const restarted = new MemorySubscriptions(
      new MemoryStore({ repositoryDirectory: directory, authorize: () => true }),
      secondStore,
      () => true,
    );
    const restored = restarted.pending(subscription.subscriptionId);
    expect(restored?.deliveryId).toBe(batch.deliveryId);
    expect(restored?.toRevision).toBe(batch.toRevision);
  });
});

describe("delivery reconciliation", () => {
  it("does not build a second batch over the same range before the first is acknowledged", async () => {
    // `docs/memory.md` §Memory Subscription: a batch "cannot be ... duplicated
    // merely because a viewer disconnected." The cursor only moves on
    // acknowledgement, so a second delivery would cover an overlapping range.
    const memory = await seeded();
    const subscriptions = new MemorySubscriptions(memory, undefined, () => true);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    await memory.change({
      requestId: "change-1",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });

    const first = subscriptions.deliver(subscription.subscriptionId)!;
    // The repository moves on; a second delivery must still be the outstanding one.
    await memory.change({
      requestId: "change-2",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: (await memory.read({ documentId: "doc-1" })).contentRef, markdown: "# Three" }],
      rationale: "third",
    });
    const second = subscriptions.deliver(subscription.subscriptionId)!;

    expect(second.deliveryId).toBe(first.deliveryId);
    expect(second.toRevision).toBe(first.toRevision);
  });
});

describe("acknowledgement atomicity", () => {
  it("advances the cursor and clears the pending batch as one durable fact", async () => {
    // `docs/storage.md` §Durability: SQLite transactions are the unit. Removing the
    // pending batch while the cursor write fails would leave a restart with no batch
    // to reconcile and no position to resume from.
    const directory = memoryDirectory();
    const subscriptionDatabase = join(directory, "atomic.db");
    const opened = await ExecutionStore.open(subscriptionDatabase);
    stores.push(opened);
    opened.run(
      `insert into executions (id, root_run_id, role, active_generation, state, revision)
       values (?, ?, ?, ?, ?, ?)`,
      "execution-1",
      "execution-1",
      "main",
      "1",
      "running",
      1,
    );
    const memory = new MemoryStore({ repositoryDirectory: directory, authorize: () => true });
    await memory.change({
      requestId: "seed",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# One" }],
      rationale: "seed",
    });
    const subscriptions = new MemorySubscriptions(memory, opened, () => true);
    const subscription = subscriptions.subscribe({ executionId: "execution-1", documentIds: ["doc-1"] });
    const contentRef = (await memory.read({ documentId: "doc-1" })).contentRef;
    await memory.change({
      requestId: "change-1",
      expectedRepositoryRevision: memory.currentRevision(),
      edits: [{ documentId: "doc-1", expectedContentRef: contentRef, markdown: "# Two" }],
      rationale: "second",
    });
    const batch = subscriptions.deliver(subscription.subscriptionId)!;
    const beforeRevision = subscriptions.positionOf(subscription.subscriptionId);

    // Refusing the cursor write must leave the pending batch in place, because the
    // acknowledgement is one unit: either both halves happened or neither did.
    opened.run(`create trigger refuse_cursor before update on subscriptions
                begin select raise(abort, 'cursor write refused'); end`);
    // The specific failure is the refused cursor write, and what did not happen is
    // that the batch disappeared or the position moved — in the database or in the
    // process.
    expect(() => subscriptions.acknowledge(batch.deliveryId, { nativeInputObserved: true })).toThrow(
      /cursor write refused/,
    );
    expect(opened.query(`select count(*) as n from subscription_batches`)[0]).toMatchObject({ n: 1 });
    expect(subscriptions.pending(subscription.subscriptionId)?.deliveryId).toBe(batch.deliveryId);
    // The position is read back from the object, not from a borrowed snapshot: a
    // rolled-back transaction must leave the in-memory cursor where it was.
    expect(subscriptions.positionOf(subscription.subscriptionId)).toBe(beforeRevision);
  });
});
