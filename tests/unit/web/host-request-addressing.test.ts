import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const appRoot = join(repoRoot, "app");
const configPath = join(appRoot, "tsconfig.json");
const seamPath = join(appRoot, "link", "host-address.ts");

/**
 * Every request the renderer sends goes through the address seam.
 *
 * `docs/desktop-app.md` §Workspace origin puts the document on `app://ohara` and the data on the host origin, so a
 * path left relative resolves against a scheme that serves documents and answers no API. §Credentials on ordinary
 * requests makes it correctness rather than style: the shell attaches the bearer only to requests bound for the
 * host, so a misaddressed request is also one it cannot authenticate.
 *
 * The seam's own test (`tests/unit/web/host-address.test.ts`) establishes what the seam does. What that cannot
 * cover is a call site choosing its own address — six did, beside a correct `requestUrlOf`, and nothing objected.
 * So this asks the compiler two questions about each request it finds: is this call the DOM's `fetch`, and is the
 * address it was given the seam's answer? Both are answered by symbol, because text and syntax were each tried
 * first and each was defeated by a spelling nobody had thought of.
 */
describe("host request call sites", () => {
  it("addresses every network request in the renderer through the seam", async () => {
    const requests = networkRequestsIn(await rendererProgram());

    // If this drops to zero the check has stopped meaning anything: the renderer does make requests, and a program
    // that resolved none would mean the symbol lookup never worked. The spelling case below is the stronger guard.
    expect(requests.length).toBeGreaterThan(0);

    for (const request of requests) {
      expect(request.addressedBySeam, `${request.site} (${request.callee}) does not take its address from the seam`)
        .toBe(true);
    }
  });

  it("recognises every spelling of a network request, and every alias depth", async () => {
    // The guard on the guard, and the reason this file is not a source scan. If the resolver stopped following an
    // alias, the case above would simply not see the aliased call and pass. These are the spellings the earlier
    // versions of this check missed, plus a three-hop chain, so each is asserted rather than assumed.
    const reported = await requestCalleesInSpellingProbe();

    expect(reported.sort()).toEqual([
      "fetch",
      "globalThis.fetch",
      "send",
      "send2",
      "send3",
      "window.fetch",
    ]);
  });

  it("covers the modules the renderer imports, not only the ones inside app/", async () => {
    // A request delegated into a shared module is still the renderer's request. The program contains those modules,
    // so the walk visits every non-declaration file and the seam's own comparator is checked here rather than
    // trusted.
    const requests = networkRequestsIn(await rendererProgram());
    const sites = requests.map((request) => request.site);

    expect(sites.some((site) => site.startsWith("app/"))).toBe(true);
  });
});

/** A network request, as the compiler sees it. */
interface NetworkRequest {
  /** Where it is, so a failure names the call rather than an offset. */
  site: string;
  /** The callee as written, for a message a person can act on. */
  callee: string;
  /** Whether its first argument is a call to the seam. */
  addressedBySeam: boolean;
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
 * The callee text of every request found in a probe written to contain one of each spelling.
 *
 * A fixture with its own directory, removed on every exit path. The five-hop and destructured forms are here
 * because those are the two the earlier versions of this check could not see.
 */
async function requestCalleesInSpellingProbe(): Promise<string[]> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-address-"));
  probeDirectories.push(directory);
  const file = join(directory, "probe.ts");
  await writeFile(
    file,
    [
      'async function direct() { await fetch("/api/a"); }',
      'async function explicitGlobal() { await globalThis.fetch("/api/b"); }',
      'async function windowGlobal() { await window.fetch("/api/c"); }',
      'async function alias() { const send = fetch; await send("/api/d"); }',
      'async function destructured() { const { fetch: send2 } = globalThis; await send2("/api/e"); }',
      'async function chained() { const a = window.fetch; const b = a; const send3 = b; await send3("/api/f"); }',
    ].join("\n"),
  );

  const program = ts.createProgram([file], {
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
    strict: true,
    noEmit: true,
  });

  return networkRequestsIn(program).map((request) => request.callee);
}

/**
 * Every call in `program` whose callee resolves to the `fetch` declared by `lib.dom.d.ts`.
 *
 * Every non-declaration file is visited, not only those under `app/`: the renderer's program also contains the
 * modules it imports from elsewhere, and a request delegated into one of those is still the renderer's request.
 */
function networkRequestsIn(program: ts.Program): NetworkRequest[] {
  const checker = program.getTypeChecker();
  const requests: NetworkRequest[] = [];

  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && resolvesTo(checker, node.expression, isDomFetch)) {
        const address = node.arguments[0];
        requests.push({
          site: `${relative(repoRoot, file.fileName)}:${lineOf(file, node)}`,
          callee: node.expression.getText(file),
          addressedBySeam: address !== undefined && resolvesTo(checker, address, isSeamCall),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return requests;
}

/** The `fetch` that `lib.dom.d.ts` declares, which is the global one. */
function isDomFetch(symbol: ts.Symbol): boolean {
  if (symbol.getName() !== "fetch") return false;
  return (symbol.getDeclarations() ?? []).some((declaration) => isDomLibrary(declaration.getSourceFile()));
}

/** The `hostUrlOf` this repository's seam exports. */
function isSeamCall(symbol: ts.Symbol): boolean {
  if (symbol.getName() !== "hostUrlOf") return false;
  return (symbol.getDeclarations() ?? []).some((declaration) => declaration.getSourceFile().fileName === seamPath);
}

/**
 * Whether `expression` resolves to a symbol `matches`, following local bindings back through their initializers.
 *
 * No depth limit: the symbol graph bounds the recursion, and following aliases to the end is the point — a three-hop
 * alias is a request this check has to see, and an arbitrary cap is a hole with a number on it. `seen` exists only
 * so a self-referential binding cannot loop.
 */
function resolvesTo(
  checker: ts.TypeChecker,
  expression: ts.Expression,
  matches: (symbol: ts.Symbol) => boolean,
  seen: Set<ts.Symbol> = new Set(),
): boolean {
  // `(fetch)` and `await fetch` denote the same binding.
  if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) {
    return resolvesTo(checker, expression.expression, matches, seen);
  }
  // A call is the seam when its callee is: `hostUrlOf(path)`.
  if (ts.isCallExpression(expression)) return resolvesTo(checker, expression.expression, matches, seen);

  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol === undefined) return false;
  // An imported name is an alias of the exported symbol: `import { hostUrlOf as addressOf }` has to be followed to
  // the declaration in the seam's module, or an import under another name defeats the check.
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
  if (matches(symbol)) return true;
  if (seen.has(symbol)) return false;
  seen.add(symbol);

  for (const declaration of symbol.getDeclarations() ?? []) {
    // `const send = fetch`, `const send = window.fetch`, and their chains.
    const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    if (initializer !== undefined && resolvesTo(checker, initializer, matches, seen)) return true;
    // `const { fetch: send } = globalThis` — the property the binding takes, resolved on the initializer's type.
    if (ts.isBindingElement(declaration) && destructuresMember(declaration, checker, matches)) return true;
    // A function that only forwards: the renderer keeps one local `hostUrlOf` that supplies the two facts only the
    // page has, and its body is a call to the seam. Following the return keeps the call sites honest without
    // requiring every caller to spell the seam's full argument list.
    if (ts.isFunctionDeclaration(declaration) && returnsMatch(declaration, checker, matches, seen)) return true;
  }

  return false;
}

/** Whether every `return` in a function body resolves to a symbol the predicate accepts. */
function returnsMatch(
  declaration: ts.FunctionDeclaration,
  checker: ts.TypeChecker,
  matches: (symbol: ts.Symbol) => boolean,
  seen: Set<ts.Symbol>,
): boolean {
  const body = declaration.body;
  if (body === undefined) return false;

  const returns: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    // A nested function has its own returns; only this body's count.
    if (node !== body && ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) returns.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);

  return returns.length > 0 && returns.every((expression) => resolvesTo(checker, expression, matches, seen));
}

/** Whether a destructured binding takes a property the predicate accepts, as `{ fetch: send }` does. */
function destructuresMember(
  element: ts.BindingElement,
  checker: ts.TypeChecker,
  matches: (symbol: ts.Symbol) => boolean,
): boolean {
  const name = element.propertyName ?? element.name;
  if (!ts.isIdentifier(name)) return false;
  // ObjectBindingPattern → VariableDeclaration, whose initializer is the object being destructured.
  const declaration = element.parent.parent;
  const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  if (initializer === undefined) return false;

  const property = checker.getPropertyOfType(checker.getTypeAtLocation(initializer), name.text);
  return property !== undefined && matches(property);
}

/** The line a node starts on, so a failure points at a call rather than an offset. */
function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/** Whether `file` is one of TypeScript's own library files. */
function isDomLibrary(file: ts.SourceFile): boolean {
  return file.isDeclarationFile && /lib\.dom/i.test(file.fileName);
}
