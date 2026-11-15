import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

/** A native entry as the recorder publishes it: the whole entry, not its text. */
function entry(message: unknown, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "message",
    id: "entry-1",
    parentId: null,
    timestamp: "2026-01-02T09:00:00.000Z",
    message,
    ...overrides,
  });
}

function seeded(bodies: Map<string, string>): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "execution-1",
    cursor: "cursor-1",
    state: {
      executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }],
      checkpoints: [],
      activeEntryRefs: [],
    },
  } satisfies ServerFrame);
  store.apply({
    type: "event",
    runId: "execution-1",
    event: {
      kind: "native_entry",
      executionId: "execution-1",
      revision: 1,
      recordRef: "ohara://session_entry/entry-1?revision=1",
      position: 0,
    },
  } satisfies ServerFrame);
  return store;
}

const ref = "ohara://session_entry/entry-1?revision=1";

describe("session surface derivation", () => {
  it("shows the turn's text, not the serialized record", () => {
    const bodies = new Map([[ref, entry({
      role: "assistant",
      content: [{ type: "text", text: "I will compare the evidence." }],
    })]]);

    const [turn] = deriveViewModel(seeded(bodies).state(), { ...viewInputs({ bodies }) }).session;

    expect(turn?.body).toBe("I will compare the evidence.");
  });

  it("takes the role from the recorded message, not from the entry kind", () => {
    // Every native entry is a `message` entry, so the entry kind cannot tell a
    // user turn from an assistant turn; the recorded message role can.
    const bodies = new Map([[ref, entry({ role: "user", content: [{ type: "text", text: "Compare these." }] })]]);

    const [turn] = deriveViewModel(seeded(bodies).state(), { ...viewInputs({ bodies }) }).session;

    expect(turn?.role).toBe("user");
  });

  it("joins several text parts without inventing separators", () => {
    const bodies = new Map([[ref, entry({
      role: "assistant",
      content: [{ type: "text", text: "First. " }, { type: "text", text: "Second." }],
    })]]);

    const [turn] = deriveViewModel(seeded(bodies).state(), { ...viewInputs({ bodies }) }).session;

    expect(turn?.body).toBe("First. Second.");
  });

  it("leaves the body empty when the record has not been read", () => {
    // An unread body is unread, not empty content: the row stays visible.
    const [turn] = deriveViewModel(seeded(new Map()).state(), { ...viewInputs({ bodies: new Map() }) }).session;

    expect(turn?.body).toBe("");
    expect(turn?.entryRef).toBe(ref);
  });

  it("does not throw on a body that is not a session entry", () => {
    const bodies = new Map([[ref, "not json"]]);

    const [turn] = deriveViewModel(seeded(bodies).state(), { ...viewInputs({ bodies }) }).session;

    expect(turn?.body).toBe("");
  });

  it("shows a tool call as a tool turn rather than as assistant prose", () => {
    const bodies = new Map([[ref, entry({
      role: "assistant",
      content: [{ type: "toolCall", id: "call-1", name: "rlm", arguments: { task: "Investigate" } }],
    })]]);

    const [turn] = deriveViewModel(seeded(bodies).state(), { ...viewInputs({ bodies }) }).session;

    expect(turn?.role).toBe("tool");
    expect(turn?.label).toBe("rlm");
  });
});
