import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const configPath = join(repoRoot, "app", "tsconfig.json");
const seamPath = join(repoRoot, "app", "link", "host-request.ts");

/**
 * The renderer has one door to the network, and it is `app/link/host-request.ts`.
 *
 * `docs/desktop-app.md` §Workspace origin puts the document on `app://ohara` and the data on the host origin, so a
 * request addressed by a path resolves against a scheme that answers no API; §Credentials on ordinary requests
 * means it also carries no bearer. Six call sites in the entry point had drifted into that shape, and the rounds
 * spent on this file are the record of trying to catch the drift from the outside — first by matching text, then
 * syntax, then by resolving symbols, then by registering each site.
 *
 * Each of those had the same weakness: it had to decide, from source alone, what an expression would evaluate to.
 * The seam makes that question unnecessary. A call site passes a path, and the only place a URL exists is the module
 * under test in `tests/unit/web/host-request.test.ts`, which replaces `fetch` and reads what it was given. So what is
 * asserted here is not an address but a count: no module in the renderer calls `fetch` except that one.
 *
 * This is a structural assertion and is named as one. It does not say where a request goes — the seam's own test
 * does, by exercising the call — and it cannot be satisfied by a site that happens to be spelled correctly, because
 * there is nothing to spell: a second call site fails the count wherever it is written.
 */
describe("the renderer's network door", () => {
  it("is only the request seam", async () => {
    const calls = fetchCallsIn(await rendererProgram());

    expect(calls.map((call) => call.site)).toEqual([relative(repoRoot, seamPath)]);
  });

  it("finds a fetch call however it is written", async () => {
    // The guard on the reader rather than on the product. A reader that silently stopped following an alias would
    // report an empty list, and a list of one would agree with it only if the seam were written the one way it is
    // today. These are the spellings earlier versions of this file missed, asserted rather than assumed.
    expect(await fetchSitesInSpellingProbe()).toEqual([
      "direct",
      "explicitGlobal",
      "windowGlobal",
      "alias",
    ]);
  });
});

/** A call the type checker resolved to the DOM's `fetch`. */
interface FetchCall {
  /** Where it is, as a path a reader can open. */
  site: string;
}

const probeDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(probeDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

/** The renderer's own program: the DOM lib, the paths and the bindings the build uses. */
async function rendererProgram(): Promise<ts.Program> {
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });
  if (config === undefined) throw new Error(`no configuration at ${configPath}`);

  return ts.createProgram(config.fileNames, config.options);
}

/**
 * The enclosing function of every `fetch` call in a probe written to contain one of each spelling.
 *
 * A fixture in its own directory, removed on every exit path. It exists because the reader's coverage is the one
 * thing this file cannot demonstrate about itself.
 */
async function fetchSitesInSpellingProbe(): Promise<string[]> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-fetch-"));
  probeDirectories.push(directory);
  const file = join(directory, "probe.ts");
  await writeFile(
    file,
    [
      'async function direct() { await fetch("/api/a"); }',
      'async function explicitGlobal() { await globalThis.fetch("/api/b"); }',
      'async function windowGlobal() { await window.fetch("/api/c"); }',
      'async function alias() { const send = fetch; await send("/api/d"); }',
    ].join("\n"),
  );

  const program = ts.createProgram([file], {
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
    strict: true,
    noEmit: true,
  });

  return fetchCallsIn(program).map((call) => call.site);
}

/**
 * Every call in `program` whose callee resolves to the `fetch` declared by `lib.dom.d.ts`.
 *
 * Every non-declaration file is visited, not only those under `app/`: the program contains the modules the renderer
 * imports, and a request delegated into one of them is still the renderer's request.
 */
function fetchCallsIn(program: ts.Program): FetchCall[] {
  const checker = program.getTypeChecker();
  const calls: FetchCall[] = [];

  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && resolvesToFetch(checker, node.expression)) {
        calls.push({ site: file.fileName.startsWith(repoRoot) ? relative(repoRoot, file.fileName) : enclosingNameOf(node) });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return calls;
}

/** The name of the nearest enclosing function declaration, for a probe that has nothing to point at on disk. */
function enclosingNameOf(node: ts.Node): string {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name !== undefined && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
  }
  return "<module scope>";
}

/**
 * Whether `expression` resolves to the `fetch` that `lib.dom.d.ts` declares, following local bindings.
 *
 * Identified by its declaration's file: the DOM library is the one place a `fetch` symbol comes from without this
 * repository declaring it, so a project-local function of the same name is not mistaken for the global. No depth
 * limit — the symbol graph bounds the recursion, and a cap would be a hole with a number on it. `seen` only stops a
 * self-referential binding from looping.
 */
function resolvesToFetch(checker: ts.TypeChecker, expression: ts.Expression, seen: Set<ts.Symbol> = new Set()): boolean {
  if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) {
    return resolvesToFetch(checker, expression.expression, seen);
  }

  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol === undefined) return false;
  // An imported or re-exported name is an alias of the symbol its module declares.
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);

  if (symbol.getName() === "fetch"
    && (symbol.getDeclarations() ?? []).some((declaration) => isDomLibrary(declaration.getSourceFile()))) {
    return true;
  }
  if (seen.has(symbol)) return false;
  seen.add(symbol);

  for (const declaration of symbol.getDeclarations() ?? []) {
    // `const send = fetch`, `const send = window.fetch`, and their chains.
    const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    if (initializer !== undefined && resolvesToFetch(checker, initializer, seen)) return true;
    // `const { fetch: send } = globalThis` — the property the binding takes, resolved on the initializer's type.
    if (ts.isBindingElement(declaration) && destructuresFetch(declaration, checker)) return true;
  }

  return false;
}

/** Whether a destructured binding takes the DOM's `fetch`, as `{ fetch: send }` does. */
function destructuresFetch(element: ts.BindingElement, checker: ts.TypeChecker): boolean {
  const name = element.propertyName ?? element.name;
  if (!ts.isIdentifier(name)) return false;
  const declaration = element.parent.parent;
  const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  if (initializer === undefined) return false;

  const property = checker.getPropertyOfType(checker.getTypeAtLocation(initializer), name.text);
  return property !== undefined && property.getName() === "fetch"
    && (property.getDeclarations() ?? []).some((declaration) => isDomLibrary(declaration.getSourceFile()));
}

/** Whether `file` is one of TypeScript's own library files. */
function isDomLibrary(file: ts.SourceFile): boolean {
  return file.isDeclarationFile && /lib\.dom/i.test(file.fileName);
}
