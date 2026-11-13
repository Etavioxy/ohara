/**
 * Normalizes Pi session events into the application's observation vocabulary.
 *
 * Upstream event shapes are read from the installed type declarations; this
 * module is the only place that knows them. Callers receive a stable union with
 * execution/generation identity attached.
 */

export interface SessionIdentity {
  executionId: string;
  generation: string;
}

export type NormalizedSessionEvent =
  | (SessionIdentity & { kind: "message_end"; durable: true; message: unknown })
  | (SessionIdentity & { kind: "message_update"; durable: false; text?: string })
  | (SessionIdentity & { kind: "entry_appended"; durable: true; entryId: string; entry: unknown })
  | (SessionIdentity & { kind: "agent_end"; durable: true; willRetry: boolean })
  | (SessionIdentity & { kind: "settled"; durable: true; aborted: boolean })
  | (SessionIdentity & { kind: "tool_execution_start"; durable: false; toolCallId: string; toolName: string })
  | (SessionIdentity & { kind: "tool_execution_end"; durable: true; toolCallId: string; toolName: string; isError: boolean })
  | (SessionIdentity & { kind: "compaction"; durable: true; phase: "start" | "end"; reason: string })
  | (SessionIdentity & { kind: "queue_update"; durable: false; steering: number; followUp: number })
  | (SessionIdentity & { kind: "unhandled"; durable: false; upstreamType: string });

/** Upstream event as received from `AgentSession.subscribe`. */
export interface UpstreamSessionEvent {
  type: string;
  [key: string]: unknown;
}

function textDeltaOf(event: UpstreamSessionEvent): string | undefined {
  const assistantEvent = event["assistantMessageEvent"] as { type?: string; delta?: string } | undefined;
  if (assistantEvent?.type === "text_delta" && typeof assistantEvent.delta === "string") {
    return assistantEvent.delta;
  }
  return undefined;
}

/**
 * Maps one upstream event to the normalized union.
 *
 * `agent_end` is not a terminal signal: Pi may still retry or continue. Only
 * `agent_settled` reports that no further automatic continuation is pending.
 */
export function normalizeSessionEvent(
  identity: SessionIdentity,
  event: UpstreamSessionEvent,
): NormalizedSessionEvent {
  switch (event.type) {
    case "message_end":
      return { ...identity, kind: "message_end", durable: true, message: event["message"] };
    case "message_update": {
      const text = textDeltaOf(event);
      return text === undefined
        ? { ...identity, kind: "message_update", durable: false }
        : { ...identity, kind: "message_update", durable: false, text };
    }
    case "entry_appended": {
      const entry = event["entry"] as { id?: string } | undefined;
      return {
        ...identity,
        kind: "entry_appended",
        durable: true,
        entryId: entry?.id ?? "",
        entry,
      };
    }
    case "agent_end":
      return { ...identity, kind: "agent_end", durable: true, willRetry: event["willRetry"] === true };
    case "agent_settled":
      return { ...identity, kind: "settled", durable: true, aborted: event["aborted"] === true };
    case "tool_execution_start":
      return {
        ...identity,
        kind: "tool_execution_start",
        durable: false,
        toolCallId: String(event["toolCallId"]),
        toolName: String(event["toolName"]),
      };
    case "tool_execution_end":
      return {
        ...identity,
        kind: "tool_execution_end",
        durable: true,
        toolCallId: String(event["toolCallId"]),
        toolName: String(event["toolName"]),
        isError: event["isError"] === true,
      };
    case "compaction_start":
      return { ...identity, kind: "compaction", durable: true, phase: "start", reason: String(event["reason"]) };
    case "compaction_end":
      return { ...identity, kind: "compaction", durable: true, phase: "end", reason: String(event["reason"]) };
    case "queue_update": {
      const steering = event["steering"] as readonly unknown[] | undefined;
      const followUp = event["followUp"] as readonly unknown[] | undefined;
      return {
        ...identity,
        kind: "queue_update",
        durable: false,
        steering: steering?.length ?? 0,
        followUp: followUp?.length ?? 0,
      };
    }
    default:
      return { ...identity, kind: "unhandled", durable: false, upstreamType: event.type };
  }
}
