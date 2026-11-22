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
 *
 * Authorization is required rather than optional. `docs/tool-execution.md`
 * §Data-flow labels keeps a child's read-set restrictions with its result, so a
 * caller that can read the parent is not thereby entitled to the child's
 * payload; the record's own policy is what decides. Opening the file and then
 * asking would be the wrong order — the locator is the host-private path, and
 * `docs/storage.md` §Identities and content puts the authority check before the
 * payload is read.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InvocationResult } from "./runtime.js";

/** The record lookup the reader needs; the store satisfies it. */
export interface RecordLocatorSource {
  readRecordLocator(id: string, revision: string): string | undefined;
  readRecord(
    id: string,
    revision: string,
    authorize: (policyRef: string) => boolean,
  ): { policyRef: string } | undefined;
}

/** Splits an `ohara://kind/id?revision=...` reference, or reports that it names nothing. */
export function parseRecordReference(reference: string): { id: string; revision: string } | undefined {
  const match = /^ohara:\/\/[^/]+\/([^?]+)\?revision=(.+)$/.exec(reference);
  if (match === null) return undefined;
  const [, id, revision] = match;
  if (id === undefined || revision === undefined) return undefined;
  return { id, revision };
}

const INVOCATION_OUTCOMES: ReadonlySet<string> = new Set(["completed", "limited", "cancelled", "failed"]);

/**
 * The invocation result a parsed payload holds, or `undefined` when it is not
 * one.
 *
 * The payload is read from storage at the persistence boundary: a corrupt or
 * stale file adopted as a result would hand the caller a shape the runtime
 * never produced, so every field the runtime defines is checked and the result
 * is constructed field by field — no assertion stands in for a check.
 */
function parsedInvocationResult(value: unknown): InvocationResult | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as {
    invocationId?: unknown;
    outcome?: unknown;
    reportRef?: unknown;
    probeRecordRefs?: unknown;
    unresolved?: unknown;
    error?: unknown;
    supportedFindingRefs?: unknown;
  };
  if (typeof candidate.invocationId !== "string") return undefined;
  if (typeof candidate.outcome !== "string" || !INVOCATION_OUTCOMES.has(candidate.outcome)) return undefined;
  if (!isStringArray(candidate.probeRecordRefs) || !isStringArray(candidate.unresolved)) return undefined;
  if (candidate.reportRef !== undefined && typeof candidate.reportRef !== "string") return undefined;
  if (candidate.supportedFindingRefs !== undefined && !isStringArray(candidate.supportedFindingRefs)) return undefined;
  let error: InvocationResult["error"];
  if (candidate.error !== undefined) {
    if (typeof candidate.error !== "object" || candidate.error === null) return undefined;
    const fields = candidate.error as { code?: unknown; message?: unknown };
    if (typeof fields.code !== "string" || typeof fields.message !== "string") return undefined;
    error = { code: fields.code, message: fields.message };
  }
  return {
    invocationId: candidate.invocationId,
    outcome: candidate.outcome as InvocationResult["outcome"],
    probeRecordRefs: [...candidate.probeRecordRefs],
    unresolved: [...candidate.unresolved],
    ...(candidate.reportRef === undefined ? {} : { reportRef: candidate.reportRef }),
    ...(error === undefined ? {} : { error }),
    ...(candidate.supportedFindingRefs === undefined ? {} : { supportedFindingRefs: [...candidate.supportedFindingRefs] }),
  };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** Asks the record's own policy whether this caller may read the payload. */
export type InvocationResultAuthority = (policyRef: string) => boolean;

/**
 * The result a settled invocation published, or `undefined` when it resolves to
 * nothing or the caller may not read it.
 *
 * A reference that does not resolve is the same answer as a row whose publish
 * failed: the slot is decided but carries no payload, which a caller can tell
 * from a result it received. Denial is the same answer too, for the reason
 * `docs/storage.md` §Policies gives — a caller that could tell denial from
 * absence would learn that a record exists.
 */
export function readInvocationResult(
  resultRef: string,
  store: RecordLocatorSource,
  dataRoot: string,
  authorize: InvocationResultAuthority,
): InvocationResult | undefined {
  const parsed = parseRecordReference(resultRef);
  if (parsed === undefined) return undefined;
  // Authorized before the locator is resolved: asking first and reading later
  // would leave the host-private path in hand for a payload the caller may not
  // see, and `docs/storage.md` §Identities and content states the order.
  const row = store.readRecord(parsed.id, parsed.revision, authorize);
  if (row === undefined) return undefined;
  const locator = store.readRecordLocator(parsed.id, parsed.revision);
  if (locator === undefined) return undefined;
  try {
    return parsedInvocationResult(JSON.parse(readFileSync(join(dataRoot, locator), "utf8")));
  } catch {
    return undefined;
  }
}
