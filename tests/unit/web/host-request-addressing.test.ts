import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const configPath = join(repoRoot, "app", "tsconfig.json");

/**
 * Where the renderer sends its requests, and to which addresses it may not send them.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell serves the document from `app://ohara` and the data from the
 * host origin, so a request addressed by a path resolves against a scheme that serves documents and answers no API.
 * §Credentials on ordinary requests makes it worse than a 404 — the shell attaches the bearer only to requests bound
 * for the host, so such a request is one it cannot authenticate either.
 *
 * Six calls in `app/main.ts` were written that way beside a correct address helper, and nothing objected. Two
 * questions are asked of every request found, and each is answerable from source.
 *
 * **Which requests there are.** Every call whose callee resolves to the `fetch` `lib.dom.d.ts` declares, however it
 * is written and however the binding was reached — text and syntax were each tried first and each was defeated by a
 * spelling nobody had thought of (`globalThis.fetch`, `window.fetch`, a destructured alias). The set is compared
 * against the register below, so a new request site is a decision to write down rather than something that appears.
 *
 * **Whether an address is provably misdirected.** Only a literal is judged, and only one verdict is available: a
 * literal path has no origin of its own and resolves against the document's. Nothing else is rejected. In
 * particular a computed address is *not* required to be any particular function — an earlier version of this file
 * demanded `hostUrlOf` and called everything else unstated, which failed a correct address built another way and
 * made the check a statement about a helper rather than about where a request goes.
 *
 * What this therefore does not establish, said plainly because an earlier version was vacuous for two rounds
 * without saying so: a computed address is not evaluated here, so a relative path inside a variable passes; and an
 * absolute address naming the wrong host passes, because which origin is right is a fact about the running shell.
 * `docs/desktop-app.md` §Host discovery and ownership makes the published origin the authority, and the launch
 * scenario is the lane that holds both, since only it can see where a request actually leaves for.
 */
describe("renderer request addresses", () => {
  it("never addresses a request with a literal path", async () => {
    const requests = requestsIn(await rendererProgram());

    const misdirected = requests.filter(
      (request) => request.address !== undefined && !targetsHost(request.address),
    );
    expect(
      misdirected.map((request) => `${request.site} ${request.address}`),
      "a literal path resolves against the origin that serves the document",
    ).toEqual([]);
  });

  it("makes every request site a decision someone wrote down", async () => {
    // Equality, not "no more than": a site that appears without a line here is how the six drifted, and a site that
    // disappears means the register is stale. The same shape as `tests/unit/desktop/unwired-rules.test.ts`, which
    // this repository already uses for "a rule exists and nothing consults it".
    const sites = requestsIn(await rendererProgram()).map((request) => request.site).sort();

    expect(sites).toEqual([...REVIEWED_REQUEST_SITES.keys()].sort());
  });

  it("names a reason for each, not a placeholder", async () => {
    for (const [site, reason] of REVIEWED_REQUEST_SITES) {
      expect(reason.length, `${site} has no reason`).toBeGreaterThan(20);
    }
  });

  it("finds every request whatever the call is written as", async () => {
    // The guard on the reader rather than on the product: a resolver that silently stopped following an alias would
    // report a shorter register and the cases above would agree with it. These are the spellings they missed.
    expect((await requestCalleesInSpellingProbe()).sort()).toEqual([
      "alias",
      "direct",
      "explicitGlobal",
      "windowGlobal",
    ]);
  });
});

/**
 * Every call site that sends a request, named for the function that makes it.
 *
 * A register, not an exemption: the reason says how that site obtains its address, so a reader can see which ones
 * the launch scenario has to stand behind. Adding a site is a decision; removing one is the fix when a site stops
 * sending.
 */
const REVIEWED_REQUEST_SITES = new Map<string, string>([
  ["exchangePairingToken", "the pairing handshake, addressed through the seam like every other request"],
  ["http.request", "the one transport the development and control clients share; its caller supplies the path"],
  ["loadInput", "reads an editor target's published text, addressed by `inputRouteOf` through the seam"],
  ["loadUsage", "reads one usage record per reference, with the revision in the query string"],
  ["records.fetch", "reads a confirmed record body at a concrete revision"],
  ["runSearch", "posts search criteria and reads back one page of hits"],
  ["saveInput", "writes an editor draft with its expected revision"],
]);

/** A call the type checker resolved to the DOM's `fetch`. */
interface Request {
  /** The name of the declaration that makes the call, so a failure names a place and not an offset. */
  site: string;
  /** The address as written when it is one literal, or `undefined` when it is computed. */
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

/**
 * The site name of every request in a probe written to contain one of each spelling.
 *
 * A fixture in its own directory, removed on every exit path. It exists because the reader's coverage is the one
 * thing this file cannot demonstrate about itself: a reader that silently stopped following aliases would report a
 * shorter register and every case above would agree with it.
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

  return requestsIn(program).map((request) => request.site);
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
        const literal = argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : undefined;
        requests.push({
          site: nameOf(node),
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
 * The name a reader would use for the code around `node`.
 *
 * Outward through the declarations that name a function, joined by dots: `records.fetch`, `http.request`,
 * `loadInput`. A line number would move whenever the file grows above it, and a site that churns is a register
 * nobody maintains. A variable that merely holds a result is not a name — `const response = await fetch(…)` would
 * otherwise make every entry `response`.
 */
function nameOf(node: ts.Node): string {
  const parts: string[] = [];

  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current)) {
      if (current.name !== undefined && ts.isIdentifier(current.name)) parts.unshift(current.name.text);
    } else if (ts.isMethodDeclaration(current)) {
      // An object literal's method: `{ async request(path) {…} }` is named `request`, and the variable holding the
      // literal supplies the rest — `http.request`, `records.fetch`.
      if (ts.isIdentifier(current.name)) parts.unshift(current.name.text);
      const container = containerOfObjectLiteral(current.parent);
      if (container !== undefined) parts.unshift(container);
    }
  }

  return parts.length === 0 ? "<module scope>" : parts.join(".");
}

/** The name of the binding an object literal is assigned to or constructed into, when it has one. */
function containerOfObjectLiteral(node: ts.Node): string | undefined {
  const parent = node.parent;
  if (parent === undefined) return undefined;
  // `const http = { … }`, and `const records = new QueryCache({ … })`.
  const declaration = ts.isCallExpression(parent) || ts.isNewExpression(parent) ? parent.parent : parent;
  if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) return declaration.name.text;
  if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return undefined;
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

/**
 * Whether a literal address names something other than the workspace scheme.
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

/** Whether `file` is one of TypeScript's own library files. */
function isDomLibrary(file: ts.SourceFile): boolean {
  return file.isDeclarationFile && /lib\.dom/i.test(file.fileName);
}
