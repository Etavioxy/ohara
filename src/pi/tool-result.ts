/**
 * The result a tool returns when it refuses a call.
 *
 * Every application tool reports a refusal the same way: the message is what the
 * model reads, and `isError` is what tells it the call did not succeed. Stating
 * that shape once keeps a tool from reporting a refusal as ordinary content,
 * which the model would then treat as an answer.
 */

import type { ApplicationToolResult } from "./application-tools.js";

export function toolFailure(message: string): ApplicationToolResult {
  return { content: message, isError: true };
}
