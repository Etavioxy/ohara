/**
 * Resolves a classification path to an executable and its passthrough argv.
 *
 * A slash-separated catalog path is a classification path: the last segment is
 * the executable name and every preceding segment is a category the executable
 * belongs to. Subcommands and arguments do not enter the path; they follow it
 * as argv.
 *
 * The shell never parses a catalog path, so a file placed at a matching
 * relative path is never executed. Resolution happens here, under the toolset
 * root, and matching is against the resolved path rather than the caller's
 * string.
 */

import { isAbsolute, normalize, sep } from "node:path";

export interface CatalogView {
  root: string;
  commandPaths: readonly string[];
  categories: ReadonlySet<string>;
  executables: ReadonlySet<string>;
}

export type ResolvedInvocation =
  | { kind: "executable"; path: string; executable: string; argv: string[] }
  | { kind: "category"; path: string; children: string[] };

export class InvocationEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvocationEntryError";
  }
}

/** Splits a classification path, rejecting empty segments and escapes. */
export function splitCatalogPath(path: string): string[] {
  if (path.length === 0) {
    throw new InvocationEntryError("a catalog path is required");
  }
  if (isAbsolute(path)) {
    throw new InvocationEntryError(`a catalog path is not an absolute path: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    throw new InvocationEntryError(`a catalog path has an empty segment: ${path}`);
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new InvocationEntryError(`a catalog path escapes the toolset root: ${path}`);
  }
  const normalized = normalize(path);
  if (normalized.startsWith("..") || normalized.includes(`..${sep}`)) {
    throw new InvocationEntryError(`a catalog path escapes the toolset root: ${path}`);
  }
  return segments;
}

/** Reports whether a classification path is admitted by a `commandPaths` grant. */
export function isCommandPathAdmitted(commandPaths: readonly string[], path: string): boolean {
  for (const grant of commandPaths) {
    if (grant === path) return true;
    if (grant.endsWith("/*")) {
      const category = grant.slice(0, -2);
      if (path.startsWith(`${category}/`)) return true;
    }
  }
  return false;
}

/**
 * Resolves `path` under the toolset root.
 *
 * A path whose last segment is a category is a discovery request: it lists that
 * category's children and executes nothing.
 */
export function resolveCatalogPath(
  catalog: CatalogView,
  path: string,
  argv: readonly string[],
): ResolvedInvocation {
  const segments = splitCatalogPath(path);
  const joined = segments.join("/");

  if (catalog.categories.has(joined)) {
    const prefix = `${joined}/`;
    const children = new Set<string>();
    for (const category of catalog.categories) {
      if (category.startsWith(prefix)) {
        children.add(category.slice(prefix.length).split("/")[0]!);
      }
    }
    for (const executable of catalog.executables) {
      if (executable.startsWith(prefix)) {
        children.add(executable.slice(prefix.length).split("/")[0]!);
      }
    }
    return { kind: "category", path: joined, children: [...children].sort() };
  }

  if (!catalog.executables.has(joined)) {
    throw new InvocationEntryError(`the catalog path is not registered: ${joined}`);
  }
  if (!isCommandPathAdmitted(catalog.commandPaths, joined)) {
    throw new InvocationEntryError(`the catalog path is outside the authorized commandPaths: ${joined}`);
  }

  return {
    kind: "executable",
    path: joined,
    executable: `${catalog.root}/${joined}`,
    argv: [...argv],
  };
}
