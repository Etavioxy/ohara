import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const configPath = join(repoRoot, "app", "tsconfig.json");

/**
 * No renderer request is addressed by a path on the document's own origin.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell serves the document from `app://ohara` and the data from the
 * host origin, so a request whose address is only a path resolves against a scheme that serves documents and
 * answers no API. §Credentials on ordinary requests makes it worse than a 404 — the shell attaches the bearer only
 * to requests bound for the host, so such a request is one it cannot authenticate either.
 *
 * Six calls in `app/main.ts` were written that way beside a correct `requestUrlOf`, and nothing objected. This
 * asserts the property they violated: an address is absolute, or it is a defect.
 *
 * What it does not assert is *which function produced* the address. `fetch(hostUrlOf(path, pageAddress()))` and a
 * correctly built absolute URL by any other route are both fine, and a check that required the first would be
 * asserting an implementation detail rather than the address. That the renderer in fact obtains its addresses from
 * `app/link/host-address.ts` is established by that module's own test and by the launch scenario; what is left for
 * this file is the shape that was wrong six times, and that shape is visible in the argument.
 *
 * Requests are found by symbol, not by spelling. Spelling lost three times: an `await fetch` scan missed a floating
 * promise, `fetch(...)` missed `globalThis.fetch(...)`, and an AST walk missed `window.fetch(...)`. Which binding a
 * call resolves to does not have spellings.
 *
 * Two limits, named because the check would otherwise claim more than it does. An address assembled into a variable
 * first — `const url = …; fetch(url)` — is not readable here, so only literal addresses are compared. And an
 * absolute address naming a *different* host passes: which origin is the right one is a fact about the running
 * shell, `docs/desktop-app.md` §Host discovery and ownership makes the published origin the authority, and the
 * launch scenario is the lane that can hold it. What is asserted here is the one shape that was wrong six times —
 * an address that stays on the workspace scheme.
 */
describe("renderer request addresses", () => {
  it("is not addressed to the document's own origin", async () => {
    // The defect with its true name: a path — with or without a leading scheme-less form — that resolves against
    // `app://ohara`. Rejecting only what `new URL` refuses would be the mirror of an earlier mistake, asserting
    // parseability instead of addressing.
    const requests = requestsIn(await rendererProgram());
    const misdirected = requests.filter((request) => request.address !== undefined && !targetsHost(request.address));

    // The resolver has to be finding the renderer's requests at all, or this passes by seeing nothing.
    expect(requests.length).toBeGreaterThan(0);

    expect(
      misdirected,
      `addressed away from the host: ${misdirected.map((request) => `${request.site} ${request.address}`).join(", ")}`,
    ).toEqual([]);
  });

  it("finds every request whatever the call is written as", async () => {
    // The guard on the guard: if the resolver stopped following an alias or a global spelling, the case above would
    // simply not see the aliased call and pass. These are the three spellings earlier versions of this check missed.
    expect((await requestCalleesInSpellingProbe()).sort()).toEqual([
      "fetch",
      "globalThis.fetch",
      "send",
      "window.fetch",
    ]);

    // And the resolver has to be finding the real ones, not only the fixture's.
    expect((await requestCalleesInRenderer()).length).toBeGreaterThan(0);
  });
});

/** A call the type checker resolved to the DOM's `fetch`. */
interface Request {
  site: string;
  callee: string;
  /** The address as written, when it is one literal; `undefined` when it is computed. */
  address?: string;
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

/** The callee of every request the resolver finds in the renderer. */
async function requestCalleesInRenderer(): Promise<string[]> {
  return requestsIn(await rendererProgram()).map((request) => request.callee);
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
 * Every call in `program` whose callee resolves to the `fetch` declared by `lib.dom.d.ts`.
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
      if (ts.isCallExpression(node) && resolvesToFetch(checker, node.expression)) {
        const argument = node.arguments[0];
        const literal = argument !== undefined
          && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
          ? argument.text
          : undefined;
        requests.push({
          site: `${relative(repoRoot, file.fileName)}:${lineOf(file, node)}`,
          callee: node.expression.getText(file),
          ...(literal === undefined ? {} : { address: literal }),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return requests;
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

  if (isDomFetch(symbol)) return true;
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

/** Whether `symbol` is the `fetch` its library file declares. */
function isDomFetch(symbol: ts.Symbol): boolean {
  if (symbol.getName() !== "fetch") return false;
  return (symbol.getDeclarations() ?? []).some((declaration) => isDomLibrary(declaration.getSourceFile()));
}

/** Whether a destructured binding takes the DOM's `fetch`, as `{ fetch: send }` does. */
function destructuresFetch(element: ts.BindingElement, checker: ts.TypeChecker): boolean {
  const name = element.propertyName ?? element.name;
  if (!ts.isIdentifier(name)) return false;
  const declaration = element.parent.parent;
  const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  if (initializer === undefined) return false;

  const property = checker.getPropertyOfType(checker.getTypeAtLocation(initializer), name.text);
  return property !== undefined && isDomFetch(property);
}

/**
 * Whether `address` names something other than the workspace scheme.
 *
 * The contract is not "the URL parses". It is that a request does not go to the origin the document was served from
 * — `app://ohara`, which serves documents and answers no API. An absolute address for the wrong host is a different
 * question and belongs to the scenario; an address with no scheme at all resolves against the document's origin,
 * which is this one exactly.
 */
function targetsHost(address: string): boolean {
  try {
    return new URL(address).protocol !== "app:";
  } catch {
    // No scheme: a path, resolved by the browser against `app://ohara`.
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
