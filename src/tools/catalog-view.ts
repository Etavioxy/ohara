/**
 * Reads the toolset catalog and the execution scope from the host's toolset root.
 *
 * The catalog is the set of classification paths the host has registered: a
 * directory under the root is a category, an executable file is an executable.
 * The scope is what this invocation may reach, read from the same root so the two
 * cannot disagree.
 *
 * A missing root and an empty one both read as no registered entries, because
 * `docs/tool-execution.md` §Existing tools and CLI discovery makes that a normal
 * starting state: "a data root with no managed CLI registered yet is a normal
 * starting state, not a fault... The host neither creates the directory on the
 * user's behalf nor refuses to start because it is empty." A root that exists and
 * cannot be read for another reason is still reported — permission denied is a data
 * root this host cannot use, not a catalog with nothing in it.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CatalogView } from "./invocation-entry.js";
import type { CommandTraits, TraitScope } from "./traits.js";

export interface LoadedCatalogView extends CatalogView {
  traits: ReadonlyMap<string, CommandTraits>;
  scope: TraitScope;
}

export class CatalogViewError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CatalogViewError";
  }
}

/** The traits a command declares, read from its sidecar file. */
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
 * Walks the toolset root and returns the catalog, the traits and the scope.
 *
 * The scope admits exactly what the catalog contains: a command is reachable only
 * when it is registered, and its traits decide whether the scope admits it.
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
      if (relative === "") {
        // The root itself. A missing one is the normal starting state, and so is an existing one with
        // nothing in it; anything else is a root this host cannot use.
        if (isMissing(error)) return;
        throw new CatalogViewError(`the toolset root cannot be read: ${root}`, { cause: error });
      }
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(".") || entry.endsWith(".traits.json")) continue;
      const child = relative === "" ? entry : `${relative}/${entry}`;
      const childAbsolute = join(root, child);
      let stats;
      try {
        stats = statSync(childAbsolute);
      } catch {
        continue;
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
    scope: {
      // The catalog is the host's own registration, so a command it lists is
      // admitted; a command whose traits declare state changes still needs the
      // scope to admit them, which the caller narrows.
      admitsStateChanging: true,
      resourceClasses: [...new Set([...traits.values()].flatMap((entry) => entry.resourceClasses))],
    },
  };
}

/**
 * Whether a directory read failed because the path is not there.
 *
 * `ENOENT` and `ENOTDIR` are both "no directory at this path": the first is the root not created yet,
 * the second is a component of the path that is a file. Neither says the host lacks permission or
 * that the disk is failing, which are the cases this module still reports.
 */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
