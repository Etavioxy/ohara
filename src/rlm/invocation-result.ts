/**
 * Reads a persisted invocation result back out of its record.
 *
 * `docs/rlm-runtime.md` §Invocation Interface: reconciliation "delivers a
 * persisted result to the reconstructed caller as ordinary follow-up input." The
 * payload is published as a record when the invocation settles, so reading it
 * back is what makes an adopted row carry the result rather than an empty
 * completion.
 *
 * The reader lives beside the runtime rather than in the composition root: the
 * shape it parses is the runtime's own `InvocationResult`, and a second copy of
 * that shape in the CLI would drift from it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InvocationResult } from "./runtime.js";

/** The record lookup the reader needs; the store satisfies it. */
export interface RecordLocatorSource {
  readRecordLocator(id: string, revision: string): string | undefined;
}

/** Splits an `ohara://kind/id?revision=...` reference, or reports that it names nothing. */
export function parseRecordReference(reference: string): { id: string; revision: string } | undefined {
  const match = /^ohara:\/\/[^/]+\/([^?]+)\?revision=(.+)$/.exec(reference);
  if (match === null) return undefined;
  const [, id, revision] = match;
  if (id === undefined || revision === undefined) return undefined;
  return { id, revision };
}

const INVOCATION_OUTCOMES: ReadonlySet<string> = new Set([
  "completed",
  "limited",
  "cancelled",
  "failed",
  "reconciliation_pending",
]);

/**
 * The invocation result a parsed payload holds, or `undefined` when it is not
 * one.
 *
 * The payload is read from storage at the persistence boundary: a corrupt or
 * stale file adopted as a result would hand the caller a shape the runtime
 * never produced, so the fields the runtime defines are checked rather than
 * asserted.
 */
function parsedInvocationResult(value: unknown): InvocationResult | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as {
    invocationId?: unknown;
    outcome?: unknown;
    probeRecordRefs?: unknown;
    unresolved?: unknown;
  };
  if (typeof candidate.invocationId !== "string") return undefined;
  if (typeof candidate.outcome !== "string" || !INVOCATION_OUTCOMES.has(candidate.outcome)) return undefined;
  if (!Array.isArray(candidate.probeRecordRefs) || !candidate.probeRecordRefs.every((ref) => typeof ref === "string")) {
    return undefined;
  }
  if (!Array.isArray(candidate.unresolved) || !candidate.unresolved.every((ref) => typeof ref === "string")) {
    return undefined;
  }
  return candidate as unknown as InvocationResult;
}

/**
 * The result a settled invocation published, or `undefined` when it resolves to
 * nothing.
 *
 * A reference that does not resolve is the same answer as a row whose publish
 * failed: the slot is decided but carries no payload, which a caller can tell
 * from a result it received.
 */
export function readInvocationResult(
  resultRef: string,
  store: RecordLocatorSource,
  dataRoot: string,
): InvocationResult | undefined {
  const parsed = parseRecordReference(resultRef);
  if (parsed === undefined) return undefined;
  const locator = store.readRecordLocator(parsed.id, parsed.revision);
  if (locator === undefined) return undefined;
  try {
    return parsedInvocationResult(JSON.parse(readFileSync(join(dataRoot, locator), "utf8")));
  } catch {
    return undefined;
  }
}
