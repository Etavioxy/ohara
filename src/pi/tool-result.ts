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

/**
 * The refusal an undeclared operation earns, or `undefined` when the operation
 * is one the tool declares.
 *
 * Every multi-operation tool validates the requested operation against its own
 * declared set the same way: an undeclared operation is refused by name rather
 * than passed through. Stating that gate once keeps the wrappers from recopying
 * it — and from drifting about what a refusal says.
 */
export function undeclaredOperationMessage(
  operation: unknown,
  declared: readonly string[],
  toolName: string,
): string | undefined {
  const name = typeof operation === "string" ? operation : "";
  if (declared.includes(name)) return undefined;
  return `the ${toolName} tool does not declare the operation ${name}`;
}
