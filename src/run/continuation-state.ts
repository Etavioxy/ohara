/**
 * Partitions the references a message cites into the three groups `continuationRef` names.
 *
 * `docs/run-lifecycle.md:140` asks for "a context manifest of task/finding/source
 * references up to the observed position". The grouping follows each reference's own kind
 * — which `parseReference` validates — rather than the shape of its path: a `report`,
 * `probe` or `assessment` reference is what a finding is recorded as, an `execution` or
 * `goal` reference names the work, and everything else a message cites is a source.
 *
 * A reference the grammar does not accept is kept in `sources` rather than dropped: a
 * manifest that silently omitted a citation would report a message as having less behind
 * it than it does, and the omission would be invisible.
 */
import { parseReference } from "../storage/reference.js";

export interface ContextManifest {
  tasks: string[];
  findings: string[];
  sources: string[];
}

/** The kinds whose references name a recorded finding. */
const FINDING_KINDS = new Set(["report", "probe", "assessment"]);
/** The kinds whose references name the work the continuation is part of. */
const TASK_KINDS = new Set(["execution", "goal"]);

export function partitionContextManifest(references: readonly string[]): ContextManifest {
  const tasks = new Set<string>();
  const findings = new Set<string>();
  const sources = new Set<string>();
  for (const reference of references) {
    let kind: string | undefined;
    try {
      kind = parseReference(reference).kind;
    } catch {
      kind = undefined;
    }
    if (kind !== undefined && TASK_KINDS.has(kind)) tasks.add(reference);
    else if (kind !== undefined && FINDING_KINDS.has(kind)) findings.add(reference);
    else sources.add(reference);
  }
  return { tasks: [...tasks], findings: [...findings], sources: [...sources] };
}
