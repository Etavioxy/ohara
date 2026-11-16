/**
 * Whether a native entry is a position a model context can be resumed from.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "`resumeEntryId` is that entry or a preceding native
 * entry with coherent tool-use/result history… An entry with a tool call still awaiting a
 * result is not a resumable model-context leaf."
 *
 * The rule exists because the next model context is built from the entries up to the
 * position: a call with no result in it is a malformed transcript, and Pi refuses to continue
 * one. Publishing such a position is therefore a checkpoint that looks resumable and is not.
 *
 * The leaf is decided from the entries, not from the tool's own state: what matters is what
 * the transcript says, and a tool that finished in another process still has no result entry.
 */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** The subset of an entry this rule reads. */
export interface LeafCandidate {
  id: string;
  type?: string;
  message?: unknown;
}

function toolCallIdsOf(message: unknown): string[] {
  if (typeof message !== "object" || message === null) return [];
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  return content
    .filter((block): block is { type: string; id: string } =>
      typeof block === "object" && block !== null
      && (block as { type?: unknown }).type === "toolCall"
      && typeof (block as { id?: unknown }).id === "string")
    .map((block) => block.id);
}

function toolResultIdOf(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const record = message as { role?: unknown; toolCallId?: unknown };
  return record.role === "toolResult" && typeof record.toolCallId === "string" ? record.toolCallId : undefined;
}

/**
 * Reports whether `entryId` is a resumable leaf.
 *
 * Every call the transcript makes before the position must have its result, and the position
 * itself must not introduce one that has none. A missing entry is not a leaf: a checkpoint
 * naming a position the file does not hold cannot be resumed.
 */
export function resumableLeafIn(entries: readonly LeafCandidate[], entryId: string): boolean {
  if (!entries.some((entry) => entry.id === entryId)) return false;

  const answered = new Set<string>();
  let pending: string[] = [];
  for (const entry of entries) {
    // Results first: an entry may be the result that answers the previous call.
    const resultId = toolResultIdOf(entry.message);
    if (resultId !== undefined) answered.add(resultId);
    pending = pending.filter((id) => !answered.has(id));

    for (const callId of toolCallIdsOf(entry.message)) {
      if (!answered.has(callId)) pending.push(callId);
    }

    if (entry.id === entryId) {
      // The position may sit after the result for every call made before it, but not before
      // any of them: "An entry with a tool call still awaiting a result is not a resumable
      // model-context leaf."
      return pending.length === 0;
    }
  }
  return false;
}

/** Binds the rule to one session's entries, which is the shape the service takes. */
export function buildLeafChecker(
  entriesOf: (sessionId: string) => readonly SessionEntry[] | undefined,
): (sessionId: string, entryId: string) => boolean {
  return (sessionId, entryId) => {
    const entries = entriesOf(sessionId);
    if (entries === undefined) return false;
    // The entries are the SDK's own, and this rule reads only `id`, `type` and `message`, so
    // the narrowing is to the subset rather than to a second declaration of them.
    return resumableLeafIn(entries as unknown as readonly LeafCandidate[], entryId);
  };
}
