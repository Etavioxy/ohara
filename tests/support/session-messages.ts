/**
 * Native session entries a check can write.
 *
 * `SessionManager.appendMessage` takes the SDK's own `Message` union, and a fixture that
 * writes `{ role: "user", content: "one" } as never` is not a message: it bypasses the type
 * that says an assistant message carries `api`, `provider`, `model`, `usage` and
 * `stopReason`. The cast compiled, and then the tests asserted against entries the SDK
 * would not accept from its own callers — so a change in the message shape would show up
 * as a crash inside a fixture rather than as a failing expectation.
 *
 * These two builders are the shape, stated once. A test that needs a different message
 * should widen this module rather than reach for a cast at the call site.
 */

import {
  fauxAssistantMessage,
  fauxText,
  type AssistantMessage,
  type UserMessage,
} from "@earendil-works/pi-ai";

/** A user message with the fields the union requires. */
export function userMessage(content: string, timestamp = 1_760_000_000_000): UserMessage {
  return { role: "user", content, timestamp };
}

/** An assistant message carrying one text block. */
export function assistantMessage(content: string, timestamp = 1_760_000_000_000): AssistantMessage {
  const message = fauxAssistantMessage([fauxText(content)]);
  return { ...message, timestamp };
}
