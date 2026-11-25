import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const configPath = join(repoRoot, "app", "tsconfig.json");
const seamPath = join(repoRoot, "app", "link", "host-address.ts");

/**
 * No renderer request is addressed to the origin that serves the document.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell serves the document from `app://ohara` and the data from the
 * host origin, so a request whose address is a path resolves against a scheme that serves documents and answers no
 * API. §Credentials on ordinary requests makes it worse than a 404 — the shell attaches the bearer only to requests
 * bound for the host, so such a request is one it cannot authenticate either.
 *
 * Six calls in `app/main.ts` were written that way beside a correct address helper, and nothing objected. This is
 * the check that would have. It asks two questions about each request it finds, and it answers them by resolution
 * rather than by matching text — text and syntax were each tried and each was defeated by a spelling nobody had
 * thought of (`globalThis.fetch`, `window.fetch`, a destructured alias).
 *
 * **Which requests.** A call whose callee resolves to the `fetch` `lib.dom.d.ts` declares, however it is written and
 * however the binding was reached.
 *
 * **Whether the address stays off the workspace scheme.** The address is classified by what the source says about
 * it. A literal is read and checked. A call to `hostUrlOf` is accepted because that function's own test establishes
 * its contract — it returns an absolute URL or throws — so a call to it cannot produce the defect this is about.
 * Anything else is rejected: not because it is not that function, but because source cannot tell what it produces,
 * and an address whose target nobody can state is the situation this check exists to prevent.
 *
 * Two things this does *not* establish, said here because an earlier version was vacuous for two rounds without
 * saying so. An absolute address naming the *wrong* host passes: which origin is the right one is a fact about the
 * running shell, and `docs/desktop-app.md` §Host discovery and ownership makes the published origin the authority,
 * so the launch scenario is the lane that can hold it. And a route is never checked — `hostUrlOf("/wrong")` passes,
 * because a route is the server's contract, not this one's.
 */
describe("renderer request addresses", () => {
  it("never hands fetch an address whose target the source cannot state", async () => {
    const requests = requestsIn(await rendererProgram());

    // If this drops to zero the check has stopped meaning anything: the renderer does make requests, and a program
    // that resolved none would mean the symbol lookup never worked. The spelling case below guards that separately.
    expect(requests.length).toBeGreaterThan(0);

    const unexplained = requests.filter((request) => request.address.kind === "unstated");
    expect(
      unexplained.map((request) => `${request.site} ${request.address.text}`),
      "an address the source cannot evaluate: use the address seam, or a literal that is absolute",
    ).toEqual([]);

    const onWorkspaceOrigin = requests.filter(
      (request) => request.address.kind === "literal" && !targetsHost(request.address.text),
    );
    expect(
      onWorkspaceOrigin.map((request) => `${request.site} ${request.address.text}`),
      "addressed to the origin that serves the document",
    ).toEqual([]);
  });

  it("finds every request whatever the call is written as", async () => {
    // The guard on the guard: if the resolver stopped following an alias or a global spelling, the case above would
    // simply not see the aliased call and pass. These are the spellings earlier versions of this check missed.
    expect((await requestCalleesInSpellingProbe()).sort()).toEqual([
      "fetch",
      "globalThis.fetch",
      "send",
      "window.fetch",
    ]);
  });

});

/** What the source says about a request's first argument. */
type Address =
  | { kind: "literal"; text: string }
  | { kind: "seam"; text: string }
  | { kind: "unstated"; text: string };

/** A call the type checker resolved to the DOM's `fetch`. */
interface Request {
  site: string;
  callee: string;
  address: Address;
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
 * The callee text of every request in a probe written to contain one of each spelling.
 *
 * A fixture in its own directory, removed on every exit path. It exists because the resolver's coverage is the one
 * thing this check cannot demonstrate about itself: a resolver that silently stopped following aliases would report
 * a clean renderer.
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
    ].join("\n"),
  );

  const program = ts.createProgram([file], {
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
    strict: true,
    noEmit: true,
  });

  return requestsIn(program).map((request) => request.callee);
}

/**
 * Every call in `program` whose callee resolves to the `fetch` declared by `lib.dom.d.ts`, with its address read.
 *
 * Every non-declaration file is visited, not only those under `app/`: the program contains the modules the renderer
 * imports, and a request delegated into one of them is still the renderer's request.
 */
function requestsIn(program: ts.Program): Request[] {
  const checker = program.getTypeChecker();
  const requests: Request[] = [];

  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && resolvesTo(checker, node.expression, isDomFetch)) {
        requests.push({
          site: `${relative(repoRoot, file.fileName)}:${lineOf(file, node)}`,
          callee: node.expression.getText(file),
          address: addressOf(checker, node.arguments[0], file),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return requests;
}

/**
 * What the source says about a request's address.
 *
 * A literal is its own text. A call to the seam is *stated* — `hostUrlOf` returns an absolute URL or throws, and
 * `tests/unit/web/host-address.test.ts` establishes that — so nothing about it is left to guess. Everything else is
 * `unstated`, which is the finding: the caller can see the request, but not where it goes.
 */
function addressOf(checker: ts.TypeChecker, argument: ts.Expression | undefined, file: ts.SourceFile): Address {
  if (argument === undefined) return { kind: "unstated", text: "" };

  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
    return { kind: "literal", text: argument.text };
  }
  // A template that starts with a `/` is a path with substitutions in it, whatever follows.
  if (ts.isTemplateExpression(argument)) {
    const head = argument.head.text;
    return { kind: "literal", text: head.startsWith("/") ? head : `${head}…` };
  }
  if (ts.isCallExpression(argument) && resolvesTo(checker, argument.expression, isSeamExport)) {
    return { kind: "seam", text: argument.getText(file) };
  }

  return { kind: "unstated", text: argument.getText(file) };
}

/**
 * Whether `expression` resolves to a symbol `matches`, following local bindings and import aliases.
 *
 * Identified by declaration rather than by name: `lib.dom.d.ts` is the one place a `fetch` symbol comes from without
 * this repository declaring it, and `hostUrlOf`'s declaration is in the seam's own file, so neither a project-local
 * function of the same name nor an import renamed on the way in defeats the answer. No depth limit — the symbol
 * graph bounds the recursion, and a cap would be a hole with a number on it. `seen` only stops a self-referential
 * binding from looping.
 */
function resolvesTo(
  checker: ts.TypeChecker,
  expression: ts.Expression,
  matches: (symbol: ts.Symbol) => boolean,
  seen: Set<ts.Symbol> = new Set(),
): boolean {
  if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) {
    return resolvesTo(checker, expression.expression, matches, seen);
  }

  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol === undefined) return false;
  // An imported or re-exported name is an alias of the symbol its module declares.
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);

  if (matches(symbol)) return true;
  if (seen.has(symbol)) return false;
  seen.add(symbol);

  for (const declaration of symbol.getDeclarations() ?? []) {
    // `const send = fetch`, `const send = window.fetch`, and their chains.
    const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    if (initializer !== undefined && resolvesTo(checker, initializer, matches, seen)) return true;
    // `const { fetch: send } = globalThis` — the property the binding takes, resolved on the initializer's type.
    if (ts.isBindingElement(declaration) && destructuresProperty(declaration, checker, matches)) return true;
  }

  return false;
}

/** Whether `symbol` is the `fetch` its library file declares. */
function isDomFetch(symbol: ts.Symbol): boolean {
  if (symbol.getName() !== "fetch") return false;
  return (symbol.getDeclarations() ?? []).some((declaration) => isDomLibrary(declaration.getSourceFile()));
}

/** Whether `symbol` is `hostUrlOf`, declared in the module that owns the address rule. */
function isSeamExport(symbol: ts.Symbol): boolean {
  if (symbol.getName() !== "hostUrlOf") return false;
  return (symbol.getDeclarations() ?? []).some((declaration) => declaration.getSourceFile().fileName === seamPath);
}

/** Whether a destructured binding takes a property the predicate accepts, as `{ fetch: send }` does. */
function destructuresProperty(
  element: ts.BindingElement,
  checker: ts.TypeChecker,
  matches: (symbol: ts.Symbol) => boolean,
): boolean {
  const name = element.propertyName ?? element.name;
  if (!ts.isIdentifier(name)) return false;
  const declaration = element.parent.parent;
  const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  if (initializer === undefined) return false;

  const property = checker.getPropertyOfType(checker.getTypeAtLocation(initializer), name.text);
  return property !== undefined && matches(property);
}

/**
 * Whether `address` names something other than the workspace scheme.
 *
 * A scheme is what decides this, and the URL parser decides it rather than this file: `new URL("app://ohara/x")` is
 * the document's own origin, while one that throws has no scheme at all and is resolved by the browser against that
 * same origin.
 */
function targetsHost(address: string): boolean {
  try {
    return new URL(address).protocol !== "app:";
  } catch {
    return false;
  }
}

/** The line a node starts on, so a failure points at a call rather than at an offset. */
function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/** Whether `file` is one of TypeScript's own library files. */
function isDomLibrary(file: ts.SourceFile): boolean {
  return file.isDeclarationFile && /lib\.dom/i.test(file.fileName);
}
