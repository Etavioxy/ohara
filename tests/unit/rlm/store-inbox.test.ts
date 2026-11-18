import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storeInbox } from "../../../src/rlm/store-inbox.js";
import type { AcceptedMessage } from "../../../src/rlm/messaging.js";
import type { InboxRow } from "../../../src/storage/execution-store.js";

/**
 * `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
 * recipient inbox and are delivered at a settled input boundary ... Delivery
 * IDs prevent duplicate injection." The adapter is the durable inbox: the row
 * it writes is keyed by the message identity, so the store's primary key
 * refuses a repeated send and the identity a recipient reads back after a
 * restart is the sender's, not a per-acceptance receipt.
 */

function acceptedMessage(overrides: Partial<AcceptedMessage> = {}): AcceptedMessage {
  return {
    messageId: "message-1",
    senderId: "agent-1",
    recipientId: "agent-2",
    sourceRefs: [],
    derivesFromNothing: true,
    content: "progress",
    deliveryId: "delivery-1",
    state: "accepted",
    ...overrides,
  };
}

/** An inbox table in memory, with the store's primary-key refusal. */
function memoryInboxStore() {
  const rows: InboxRow[] = [];
  const locators = new Map<string, string>();
  const delivered: string[] = [];
  return {
    rows,
    locators,
    delivered,
    recordInboxEntry(row: InboxRow): void {
      if (rows.some((existing) => existing.id === row.id)) {
        const error = new Error("UNIQUE constraint failed: inbox.id") as Error & { code: string };
        error.code = "SQLITE_CONSTRAINT_PRIMARYKEY";
        throw error;
      }
      rows.push({ ...row });
    },
    readInbox(recipientId: string): InboxRow[] {
      return rows.filter((row) => row.recipientId === recipientId).map((row) => ({ ...row }));
    },
    markInboxDelivered(id: string, nativeInputEntryId?: string): void {
      const row = rows.find((existing) => existing.id === id);
      if (row === undefined) throw new Error(`no inbox entry ${id}`);
      row.state = "delivered";
      row.nativeInputEntryId = nativeInputEntryId ?? row.nativeInputEntryId;
      delivered.push(id);
    },
    readRecordLocator(id: string, revision: string): string | undefined {
      return locators.get(`${id}@${revision}`);
    },
  };
}

function publishedOf(store: ReturnType<typeof memoryInboxStore>) {
  const published: { message: AcceptedMessage; payloadRef: string }[] = [];
  return {
    published,
    publishPayload: (message: AcceptedMessage, payloadRef: string) => {
      published.push({ message, payloadRef });
    },
    store,
  };
}

function storeInboxOver(store: ReturnType<typeof memoryInboxStore>, dataRoot: string) {
  const { published, publishPayload } = publishedOf(store);
  return {
    published,
    inbox: storeInbox({ store, dataRoot, publishPayload }),
  };
}

describe("storeInbox", async () => {
  it("accepts a message only after its payload is durable", async () => {
    // `docs/storage.md` §Content objects: "write and flush the content object
    // before publishing its reference." A row written before its payload exists
    // is an acceptance whose content cannot be delivered.
    let published = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = memoryInboxStore();
    const inbox = storeInbox({
      store,
      dataRoot: tmpdir(),
      publishPayload: async () => {
        await gate;
        published = true;
      },
    });

    const accepted = inbox.record(acceptedMessage());
    let recordResolved = false;
    void Promise.resolve(accepted).then(() => {
      recordResolved = true;
    });    await Promise.resolve();
    await Promise.resolve();
    expect(recordResolved).toBe(false);
    expect(published).toBe(false);
    expect(store.rows).toHaveLength(0);

    release();
    await accepted;
    expect(published).toBe(true);
    expect(store.rows).toHaveLength(1);
  });

  it("writes the row under the message identity, not the delivery receipt", async () => {    const store = memoryInboxStore();
    const { inbox, published } = storeInboxOver(store, tmpdir());

    await inbox.record(acceptedMessage({ deliveryId: "delivery-1" }));

    expect(store.rows).toEqual([
      {
        id: "message-1",
        recipientId: "agent-2",
        senderId: "agent-1",
        kind: "message",
        payloadRef: "ohara://message/message-1?revision=1",
        sourceRefs: [],
        derivedFrom: [],
        state: "accepted",
      },
    ]);
    expect(published).toEqual([
      {
        message: expect.objectContaining({ messageId: "message-1" }),
        payloadRef: "ohara://message/message-1?revision=1",
      },
    ]);
  });

  it("reads the sender's message identity back after a reopen", async () => {
    const store = memoryInboxStore();
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-inbox-"));
    try {
      writeFileSync(join(dataRoot, "payload-1"), "progress", "utf8");
      store.locators.set("message-1@1", "payload-1");
      await storeInboxOver(store, dataRoot).inbox.record(acceptedMessage());

      // A second adapter over the same store is what a restart looks like: the
      // identity it reads back is the one the sender chose, not the row key of a
      // per-acceptance receipt.
      const afterRestart = storeInboxOver(store, dataRoot).inbox;

      expect(afterRestart.waiting("agent-2")).toEqual([
        expect.objectContaining({ messageId: "message-1", deliveryId: "message-1" }),
      ]);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("carries the derivation the delivery recheck resolves through a reopen", async () => {
    // `docs/storage.md` §Policies: "evaluation resolves their current revisions,
    // so revocation propagates to derived content." A wider `derivedFrom` that
    // lived only in the acceptance call would vanish at the restart, and the
    // delivery would recheck an incomplete derivation.
    const store = memoryInboxStore();
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-inbox-"));
    try {
      writeFileSync(join(dataRoot, "payload-1"), "progress", "utf8");
      store.locators.set("message-1@1", "payload-1");
      await storeInboxOver(store, dataRoot).inbox.record(
        acceptedMessage({
          sourceRefs: ["ohara://probe/visa?revision=1"],
          derivedFrom: ["ohara://probe/other?revision=1"],
        }),
      );

      const afterRestart = storeInboxOver(store, dataRoot).inbox;

      expect(afterRestart.waiting("agent-2")).toEqual([
        expect.objectContaining({
          sourceRefs: ["ohara://probe/visa?revision=1"],
          derivedFrom: ["ohara://probe/other?revision=1"],
        }),
      ]);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("refuses a repeated message identity", async () => {
    const store = memoryInboxStore();
    const { inbox } = storeInboxOver(store, tmpdir());
    await inbox.record(acceptedMessage());

    // The primary key refuses the repeat, so a duplicate cannot be accepted
    // twice by a caller that forgot to check — including one after a restart.
    await expect(inbox.record(acceptedMessage())).rejects.toThrow(/messageId/);
  });

  it("reads the content through the row's payload reference", async () => {
    const store = memoryInboxStore();
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-inbox-"));
    try {
      writeFileSync(join(dataRoot, "payload-1"), "the family route needs a separate application", "utf8");
      store.locators.set("message-1@1", "payload-1");
      const { inbox } = storeInboxOver(store, dataRoot);
      await inbox.record(acceptedMessage());

      const [waiting] = inbox.waiting("agent-2");

      expect(waiting?.content).toBe("the family route needs a separate application");
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("does not claim a message whose payload does not resolve", async () => {
    const store = memoryInboxStore();
    const { inbox } = storeInboxOver(store, tmpdir());
    await inbox.record(acceptedMessage());

    // A payload that could not be published or has since become unreadable is
    // not an intentionally empty message: claiming it would hand the recipient
    // a blank body indistinguishable from one the sender wrote. The row stays
    // pending, inspectable, until its payload is readable.
    expect(inbox.waiting("agent-2")).toHaveLength(0);
  });

  it("marks the delivery consumed by the row identity", async () => {
    const store = memoryInboxStore();
    const { inbox } = storeInboxOver(store, tmpdir());
    await inbox.record(acceptedMessage());

    inbox.markDelivered("message-1");

    expect(store.delivered).toEqual(["message-1"]);
    expect(inbox.waiting("agent-2")).toHaveLength(0);
  });
});
