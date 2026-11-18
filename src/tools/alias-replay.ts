/**
 * Replays the recorded Alias mutations into the bindings a restart needs.
 *
 * `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare the
 * expected revision and record the mutation." The records are the durable half
 * of the catalog: a host that rebuilt an empty binding list would report
 * bindings it does not hold, and a revision that restarted from "1" would
 * accept a writer whose expected revision the durable catalog had already
 * moved past.
 *
 * The replay lives beside the tool rather than in the composition root: the
 * mutation shapes it applies are the tool's own `AliasMutation`, and a second
 * copy of them in the CLI would drift from it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AliasBinding, AliasMutation } from "./alias.js";

/** The record lookup the replay needs; the store satisfies it. */
export interface AliasRecordSource {
  readRecordLocator(id: string, revision: string): string | undefined;
}

/** The id the binding mutations are published under. */
export const ALIAS_BINDING_RECORD_ID = "toolset-bindings";

/** Reports whether a parsed payload is one of the mutations the tool records. */
function aliasMutationOf(value: unknown): AliasMutation | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { operation?: unknown; catalogRevision?: unknown };
  if (typeof candidate.catalogRevision !== "string") return undefined;
  if (candidate.operation === "bind") {
    const binding = (candidate as { binding?: unknown }).binding as
      | { cliId?: unknown; promptTemplateRef?: unknown; revision?: unknown }
      | undefined;
    if (
      binding === undefined ||
      typeof binding.cliId !== "string" ||
      typeof binding.promptTemplateRef !== "string" ||
      typeof binding.revision !== "string"
    ) {
      return undefined;
    }
    return {
      operation: "bind",
      binding: { cliId: binding.cliId, promptTemplateRef: binding.promptTemplateRef, revision: binding.revision },
      catalogRevision: candidate.catalogRevision,
    };
  }
  if (candidate.operation === "unbind") {
    const cliId = (candidate as { cliId?: unknown }).cliId;
    if (typeof cliId !== "string") return undefined;
    return { operation: "unbind", cliId, catalogRevision: candidate.catalogRevision };
  }
  return undefined;
}

/**
 * The bindings and catalog revision the recorded mutations add up to.
 *
 * Revisions are read in order from the first one after the catalog's initial
 * revision; a missing locator ends the log. A payload that is not a mutation
 * the tool records is refused rather than skipped: replaying it as an empty
 * step would silently drop the change it carried.
 */
export function replayAliasBindings(
  source: AliasRecordSource,
  dataRoot: string,
): { bindings: AliasBinding[]; revision: string } {
  const bindings: AliasBinding[] = [];
  let revision = "1";
  for (let next = 2; ; next += 1) {
    const locator = source.readRecordLocator(ALIAS_BINDING_RECORD_ID, String(next));
    if (locator === undefined) break;
    const parsed: unknown = JSON.parse(readFileSync(join(dataRoot, locator), "utf8"));
    const mutation = aliasMutationOf(parsed);
    if (mutation === undefined) {
      throw new Error(`the recorded alias mutation at revision ${next} is not one the tool records`);
    }
    if (mutation.operation === "bind") {
      const existing = bindings.findIndex((candidate) => candidate.cliId === mutation.binding.cliId);
      if (existing === -1) bindings.push(mutation.binding);
      else bindings[existing] = mutation.binding;
    } else {
      const index = bindings.findIndex((candidate) => candidate.cliId === mutation.cliId);
      if (index !== -1) bindings.splice(index, 1);
    }
    revision = mutation.catalogRevision;
  }
  return { bindings, revision };
}
