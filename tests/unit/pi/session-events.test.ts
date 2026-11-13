import { describe, expect, it } from "vitest";
import { normalizeSessionEvent } from "../../../src/pi/session-events.js";

const identity = { executionId: "execution-1", generation: "1" };

describe("normalizeSessionEvent", () => {
  it("keeps the native entry reference of an appended entry", () => {
    const event = normalizeSessionEvent(identity, {
      type: "entry_appended",
      entry: { id: "entry-7", type: "message", message: { role: "user", content: [] } },
    });

    expect(event).toMatchObject({ kind: "entry_appended", entryId: "entry-7" });
  });

  it("marks a completed message as a durable message boundary", () => {
    const event = normalizeSessionEvent(identity, {
      type: "message_end",
      message: { role: "assistant", content: [] },
    });

    expect(event).toMatchObject({ kind: "message_end", durable: true });
  });

  it("marks a text delta as transient", () => {
    const event = normalizeSessionEvent(identity, {
      type: "message_update",
      message: { role: "assistant", content: [] },
      delta: { type: "text_delta", text: "hel" },
    });

    expect(event).toMatchObject({ kind: "message_update", durable: false });
  });

  it("carries the abort flag of a settled event", () => {
    const event = normalizeSessionEvent(identity, { type: "agent_settled", aborted: true });

    expect(event).toMatchObject({ kind: "settled", aborted: true });
  });

  it("reports an unknown upstream event kind instead of dropping it", () => {
    const event = normalizeSessionEvent(identity, { type: "some_future_event", payload: 1 });

    expect(event).toMatchObject({ kind: "unhandled", upstreamType: "some_future_event" });
  });
});
