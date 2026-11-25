/**
 * Reads the toolset catalog and the execution scope from the host's toolset root.
 *
 * The catalog is the set of classification paths the host has registered: a
 * directory under the root is a category, an executable file is an executable.
 * What the catalog's own entries declare about their effects and resource classes
 * is read from the same root, so a listing and an invocation cannot disagree about
 * what a command says of itself. It is not an authorization: an execution's scope
 * comes from the scope record, which is a different source on purpose.
 *
 * A missing root and an empty one both read as no registered entries, because
 * `docs/tool-execution.md` §Existing tools and CLI discovery makes that a normal
 * starting state: "a data root with no managed CLI registered yet is a normal
 * starting state, not a fault... The host neither creates the directory on the
 * user's behalf nor refuses to start because it is empty." A directory this host
 * cannot read is still reported, at the root or under it — the same rule at every
 * depth, so a catalog that was only partly walkable is not served as the whole one.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CatalogView } from "./invocation-entry.js";
import type { CommandTraits, TraitScope } from "./traits.js";

export interface LoadedCatalogView extends CatalogView {
  traits: ReadonlyMap<string, CommandTraits>;
  /**
   * What the catalog's own entries declare.
   *
   * Not an authorization: `docs/tool-execution.md` §Capability enforcement makes a scope the execution's, and
   * a scope derived from the traits it will check admits everything those traits declare. An invocation
   * passes the execution's scope; this is what a caller with no execution — a discovery listing — has.
   */
  declaredScope: TraitScope;
}

export class CatalogViewError extends Error {
  /**
   * A catalog this host could not read is a rejected action, not an unavailable host: the bytes are
   * there and retrying re-reads them. Without a code the CLI's classifier fell through to
   * `unexpected_failure` and advised a retry.
   */
  readonly code = "unreadable_catalog";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CatalogViewError";
  }
}

/**
 * The traits a command declares, read from its sidecar file.
 *
 * `docs/tool-execution.md` §Command Traits: "A node whose traits cannot be resolved is unavailable
 * rather than defaulted to read-only." That sentence puts the consequence on the node, not on the
 * catalog, so every way of not resolving — an absent sidecar, one that does not parse, one this
 * process cannot read — answers `undefined` here. The unavailability is then the invocation's to
 * report: `src/tools/invocation-entry-runner.ts` refuses a command with no resolved traits by name,
 * which is the node being unavailable and saying so. Discarding the whole catalog instead would
 * withdraw every other command over one sidecar the contract keeps local.
 */
function traitsOf(root: string, path: string): CommandTraits | undefined {
  try {
    const raw = readFileSync(join(root, `${path}.traits.json`), "utf8");
    const parsed = JSON.parse(raw) as Partial<CommandTraits>;
    if (!Array.isArray(parsed.effects) || !Array.isArray(parsed.resourceClasses)) return undefined;
    return { effects: parsed.effects, resourceClasses: parsed.resourceClasses };
  } catch {
    return undefined;
  }
}

/**
 * Walks the toolset root and returns the catalog, the traits and what they declare.
 *
 * `declaredScope` is the union of what the entries declare, and it is not what an invocation is
 * authorized by: a scope derived from the traits it will check admits everything those traits declare,
 * so a caller with an execution passes the execution's scope to the entry point instead.
 */
export function loadCatalogView(root: string): LoadedCatalogView {
  const categories = new Set<string>();
  const executables = new Set<string>();
  const traits = new Map<string, CommandTraits>();
  const commandPaths: string[] = [];

  const walk = (relative: string): void => {
    const absolute = relative === "" ? root : join(root, relative);
    let entries: string[];
    try {
      entries = readdirSync(absolute);
    } catch (error) {
      // Absence at any depth is not a fault: the root may not have been created yet, and a category
      // may have been removed while this walk was running. Anything else — permission denied, a name
      // the filesystem will not address — is a catalog this host did not read, and answering with the
      // part it managed to see would report a complete catalog over an incomplete one.
      if (isAbsent(error)) return;
      throw new CatalogViewError(`the toolset catalog cannot be read at ${relative || "."}`, { cause: error });
    }
    for (const entry of entries) {
      if (entry.startsWith(".") || entry.endsWith(".traits.json")) continue;
      const child = relative === "" ? entry : `${relative}/${entry}`;
      const childAbsolute = join(root, child);
      let stats;
      try {
        stats = statSync(childAbsolute);
      } catch (error) {
        // The same rule the listing above follows, applied to the same entry: an entry that is gone
        // between the listing and this call is not a catalog failure, and anything else — an entry this
        // process may not stat — is the incomplete catalog this walk refuses to serve.
        if (isAbsent(error)) continue;
        throw new CatalogViewError(`the toolset entry cannot be read at ${child}`, { cause: error });
      }
      if (stats.isDirectory()) {
        categories.add(child);
        commandPaths.push(`${child}/*`);
        walk(child);
        continue;
      }
      if (!stats.isFile()) continue;
      executables.add(child);
      commandPaths.push(child);
      const declared = traitsOf(root, child);
      if (declared !== undefined) traits.set(child, declared);
    }
  };

  walk("");

  return {
    root,
    commandPaths,
    categories,
    executables,
    traits,
    // What the catalog's own entries declare, for callers that have no execution scope to
    // narrow it with — a discovery listing, or a check of the catalog alone. It is not an
    // authorization: `docs/tool-execution.md` §Capability enforcement makes a scope the execution's,
    // and a scope derived from the very traits it will check admits everything those traits
    // declare, which is why an invocation passes the execution's scope instead.
    declaredScope: {
      admitsStateChanging: true,
      resourceClasses: [...new Set([...traits.values()].flatMap((entry) => entry.resourceClasses))],
    },
  };
}

/**
 * Whether a directory read failed because the path is not there.
 *
 * Only `ENOENT`: the path does not exist, which is the normal starting state. `ENOTDIR` is a different
 * fact — something on the path is a file, so the `toolset` root is not a directory at all — and
 * `docs/tool-execution.md` §Existing tools and CLI discovery counts "a path the filesystem will not
 * address" as a catalog the host did not see rather than one with no entries.
 */
function isAbsent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
