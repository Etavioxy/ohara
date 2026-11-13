import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { normalizeSessionEvent } from "../../../src/pi/session-events.js";

const identity = { executionId: "execution-1", generation: "1" };

function userMessage(text: string) {
  return { role: "user" as const, content: [fauxText(text)], timestamp: Date.now() };
}

describe("normalizeSessionEvent", () => {
  it("keeps the native entry reference of an appended entry", () => {
    const event = normalizeSessionEvent(identity, {
      type: "entry_appended",
      entry: { id: "entry-7", type: "message", message: userMessage("hi") },
    } as AgentSessionEvent);

    expect(event).toMatchObject({ kind: "entry_appended", entryId: "entry-7" });
  });

  it("marks a completed message as a durable message boundary", () => {
    const event = normalizeSessionEvent(identity, {
      type: "message_end",
      message: fauxAssistantMessage([fauxText("done")]),
    });

    expect(event).toMatchObject({ kind: "message_end", durable: true });
  });

  it("extracts the text of a streaming delta", () => {
    const partial = fauxAssistantMessage([fauxText("hel")]);
    const event = normalizeSessionEvent(identity, {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hel", partial },
    });

    expect(event).toMatchObject({ kind: "message_update", durable: false, text: "hel" });
  });

  it("marks a non-text update as transient without a text field", () => {
    const partial = fauxAssistantMessage([fauxText("")]);
    const event = normalizeSessionEvent(identity, {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "start", partial },
    });

    expect(event).toMatchObject({ kind: "message_update", durable: false });
    expect(event).not.toHaveProperty("text");
  });

  it("carries the abort flag of a settled event", () => {
    const event = normalizeSessionEvent(identity, { type: "agent_settled", aborted: true });

    expect(event).toMatchObject({ kind: "settled", aborted: true });
  });

  it("reports an upstream event with no durable meaning as transient", () => {
    const event = normalizeSessionEvent(identity, { type: "agent_start" });

    expect(event).toMatchObject({ kind: "transient", upstreamType: "agent_start" });
  });

  it("reports a tool execution end with its error flag", () => {
    const event = normalizeSessionEvent(identity, {
      type: "tool_execution_end",
      toolCallId: "call-1",
      toolName: "read",
      result: {},
      isError: true,
    });

    expect(event).toMatchObject({ kind: "tool_execution_end", toolCallId: "call-1", isError: true });
  });

  it("counts queued steering and follow-up messages", () => {
    const event = normalizeSessionEvent(identity, {
      type: "queue_update",
      steering: ["a"],
      followUp: ["b", "c"],
    });

    expect(event).toMatchObject({ kind: "queue_update", steering: 1, followUp: 2 });
  });
});
