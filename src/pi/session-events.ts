/**
 * Normalizes Pi session events into the application's observation vocabulary.
 *
 * Upstream event shapes come from the installed type declarations. The switch
 * names every kind this application gives meaning to; a kind it does not name
 * falls through to `transient`, which carries the upstream type so an operator
 * can still see that it arrived. Adding an upstream kind therefore does not fail
 * the type check — it becomes `transient` until this module gives it a meaning.
 */

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

export interface SessionIdentity {
  executionId: string;
  generation: string;
}

/**
 * `durable` marks an event that is itself a persistence boundary.
 *
 * Only two upstream events qualify: `message_end` is where a completed message
 * is appended to the native session, and `entry_appended` is where an entry
 * becomes part of the native history. `agent_end`, `agent_settled`,
 * `tool_execution_end` and `compaction_start` are lifecycle signals — upstream
 * does not define them as the point where anything is persisted, and a run-end
 * event may still be followed by a retry or a continuation.
 */
export type NormalizedSessionEvent =
  | (SessionIdentity & { kind: "message_end"; durable: true; message: unknown })
  | (SessionIdentity & { kind: "message_update"; durable: false; text?: string })
  | (SessionIdentity & { kind: "entry_appended"; durable: true; entryId: string; entry: unknown })
  | (SessionIdentity & { kind: "agent_end"; durable: false; willRetry: boolean })
  | (SessionIdentity & { kind: "settled"; durable: false; aborted: boolean })
  | (SessionIdentity & { kind: "tool_execution_start"; durable: false; toolCallId: string; toolName: string })
  | (SessionIdentity & { kind: "tool_execution_end"; durable: false; toolCallId: string; toolName: string; isError: boolean })
  | (SessionIdentity & { kind: "compaction"; durable: false; phase: "start" | "end"; reason: string })
  | (SessionIdentity & { kind: "queue_update"; durable: false; steering: number; followUp: number })
  | (SessionIdentity & { kind: "transient"; durable: false; upstreamType: string });

function textDeltaOf(event: Extract<AgentSessionEvent, { type: "message_update" }>): string | undefined {
  const assistantEvent = event.assistantMessageEvent;
  return assistantEvent.type === "text_delta" ? assistantEvent.delta : undefined;
}

/**
 * Maps one upstream event to the normalized union.
 *
 * `agent_end` is not a terminal signal: Pi may still retry or continue. Only
 * `agent_settled` reports that no further automatic continuation is pending.
 *
 * Events that carry no durable application meaning are reported as `transient`
 * with their upstream type, so an operator can still see that they arrived.
 */
export function normalizeSessionEvent(
  identity: SessionIdentity,
  event: AgentSessionEvent,
): NormalizedSessionEvent {
  switch (event.type) {
    case "message_end":
      return { ...identity, kind: "message_end", durable: true, message: event.message };
    case "message_update": {
      const text = textDeltaOf(event);
      return text === undefined
        ? { ...identity, kind: "message_update", durable: false }
        : { ...identity, kind: "message_update", durable: false, text };
    }
    case "entry_appended":
      return {
        ...identity,
        kind: "entry_appended",
        durable: true,
        entryId: event.entry.id,
        entry: event.entry,
      };
    case "agent_end":
      return { ...identity, kind: "agent_end", durable: false, willRetry: event.willRetry };
    case "agent_settled":
      return { ...identity, kind: "settled", durable: false, aborted: event.aborted };
    case "tool_execution_start":
      return {
        ...identity,
        kind: "tool_execution_start",
        durable: false,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
      };
    case "tool_execution_end":
      return {
        ...identity,
        kind: "tool_execution_end",
        durable: false,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
      };
    case "compaction_start":
      return { ...identity, kind: "compaction", durable: false, phase: "start", reason: event.reason };
    case "compaction_end":
      return { ...identity, kind: "compaction", durable: false, phase: "end", reason: event.reason };
    case "queue_update":
      return {
        ...identity,
        kind: "queue_update",
        durable: false,
        steering: event.steering.length,
        followUp: event.followUp.length,
      };
    default:
      // Every remaining upstream kind is transient for observation purposes.
      return { ...identity, kind: "transient", durable: false, upstreamType: event.type };
  }
}
