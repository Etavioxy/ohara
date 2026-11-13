/**
 * Validates and formats `ohara://kind/id?revision=...` record references.
 *
 * Opaque `*Ref` strings in the owning contracts encode this object. Public
 * clients never supply arbitrary filesystem paths.
 */

export type RecordKind =
  | "session_entry"
  | "probe"
  | "report"
  | "material"
  | "checkpoint"
  | "memory_revision"
  | "presentation"
  | "execution"
  | "invocation"
  | "goal"
  | "configuration"
  | "scope"
  | "policy"
  | "usage"
  | "assessment"
  | "command_result"
  | "message"
  | "orchestration"
  | "context";

const RECORD_KINDS: ReadonlySet<string> = new Set<RecordKind>([
  "session_entry",
  "probe",
  "report",
  "material",
  "checkpoint",
  "memory_revision",
  "presentation",
  "execution",
  "invocation",
  "goal",
  "configuration",
  "scope",
  "policy",
  "usage",
  "assessment",
  "command_result",
  "message",
  "orchestration",
  "context",
]);

export interface RecordReference {
  kind: RecordKind;
  id: string;
  revision: string;
}

export class ReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferenceError";
  }
}

export function formatReference(reference: RecordReference): string {
  return `ohara://${reference.kind}/${encodeURIComponent(reference.id)}?revision=${encodeURIComponent(reference.revision)}`;
}

export function parseReference(value: string): RecordReference {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ReferenceError(`not a record reference: ${value}`);
  }
  if (url.protocol !== "ohara:") {
    throw new ReferenceError(`not an ohara reference: ${value}`);
  }
  const kind = url.hostname;
  if (!RECORD_KINDS.has(kind)) {
    throw new ReferenceError(`unknown record kind: ${kind}`);
  }
  const id = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (id.length === 0) {
    throw new ReferenceError(`record reference has no id: ${value}`);
  }
  const revision = url.searchParams.get("revision");
  if (revision === null || revision.length === 0) {
    throw new ReferenceError(`record reference has no revision: ${value}`);
  }
  return { kind: kind as RecordKind, id, revision };
}
