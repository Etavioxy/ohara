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
  /**
   * The code a CLI classifies this by, or none when the caller decides.
   *
   * `docs/tool-execution.md` §Invocation entry: `_` and `ohara tool` "are the same invocation", so a
   * refusal reaches a caller the same way from either — it carries a code instead of arriving as prose
   * the classifier cannot read. Which code is the refusal's own fact, not this class's: a path that is
   * not in the catalog is a rejected action (`docs/run-lifecycle.md` §Run Executable, 5), and an
   * argument that cannot be a catalog path at all is a malformed one (2), so the two throwers name
   * their own.
   */
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InvocationEntryError";
    this.code = code;
  }
}

/** Splits a classification path, rejecting empty segments and escapes. */
export function splitCatalogPath(path: string): string[] {
  if (path.length === 0) {
    throw new InvocationEntryError("malformed_arguments", "a catalog path is required");
  }
  if (isAbsolute(path)) {
    throw new InvocationEntryError("malformed_arguments", `a catalog path is not an absolute path: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    throw new InvocationEntryError("malformed_arguments", `a catalog path has an empty segment: ${path}`);
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new InvocationEntryError("malformed_arguments", `a catalog path escapes the toolset root: ${path}`);
  }
  const normalized = normalize(path);
  if (normalized.startsWith("..") || normalized.includes(`..${sep}`)) {
    throw new InvocationEntryError("malformed_arguments", `a catalog path escapes the toolset root: ${path}`);
  }
  return segments;
}

/** Reports whether a classification path is admitted by a `commandPaths` grant. */
export function isCommandPathAdmitted(commandPaths: readonly string[], path: string): boolean {
  for (const grant of commandPaths) {
    if (grant === path) return true;
    if (!grant.endsWith("/*")) continue;
    const category = grant.slice(0, -2);
    if (!path.startsWith(`${category}/`)) continue;
    // `*` occupies the final segment only, so it covers the executables filed
    // directly under the category. A deeper path is filed under a different
    // category and needs its own grant.
    const remainder = path.slice(category.length + 1);
    if (!remainder.includes("/")) return true;
  }
  return false;
}

/**
 * Reports whether a grant reaches something filed at or beneath `category`.
 *
 * Discovery is answered for the categories a caller can already use. Listing a
 * category the caller holds no grant in would name paths it cannot invoke, which
 * is the discovery-shaped half of the same existence oracle an invocation
 * refusal would be.
 */
function grantReachesCategory(commandPaths: readonly string[], category: string): boolean {
  for (const grant of commandPaths) {
    const named = grant.endsWith("/*") ? grant.slice(0, -2) : grant;
    if (named === category || named.startsWith(`${category}/`)) return true;
  }
  return false;
}

/** The children of `category` that the caller's grants actually reach. */
function admittedChildrenOf(catalog: CatalogView, category: string): string[] {
  const prefix = `${category}/`;
  const children = new Set<string>();
  for (const executable of catalog.executables) {
    if (!executable.startsWith(prefix)) continue;
    const segments = executable.slice(prefix.length).split("/");
    if (segments.length !== 1) continue;
    if (isCommandPathAdmitted(catalog.commandPaths, executable)) children.add(segments[0]!);
  }
  for (const subcategory of catalog.categories) {
    if (!subcategory.startsWith(prefix)) continue;
    const segments = subcategory.slice(prefix.length).split("/");
    if (segments.length !== 1) continue;
    if (grantReachesCategory(catalog.commandPaths, subcategory)) children.add(segments[0]!);
  }
  return [...children].sort();
}

/**
 * The one refusal a caller sees.
 *
 * A registered path the caller may not invoke and a path that is not registered
 * at all answer in the same words. Two different refusals turn the entry into an
 * existence oracle: ask for every candidate path, and the wording separates the
 * catalog's contents from everything else.
 */
function unavailable(path: string): InvocationEntryError {
  return new InvocationEntryError("unregistered_path", `the catalog path is unavailable: ${path}`);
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
  // Splitting rejects escapes and reports a malformed path, which is not the
  // same question as "does this path exist".
  const segments = splitCatalogPath(path);
  const joined = segments.join("/");

  if (!catalog.categories.has(joined) && !catalog.executables.has(joined)) {
    throw unavailable(joined);
  }

  if (catalog.categories.has(joined)) {
    if (!grantReachesCategory(catalog.commandPaths, joined)) throw unavailable(joined);
    return { kind: "category", path: joined, children: admittedChildrenOf(catalog, joined) };
  }

  if (!isCommandPathAdmitted(catalog.commandPaths, joined)) {
    throw unavailable(joined);
  }

  return {
    kind: "executable",
    path: joined,
    executable: `${catalog.root}/${joined}`,
    argv: [...argv],
  };
}
