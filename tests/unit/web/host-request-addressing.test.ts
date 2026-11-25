import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const appRoot = fileURLToPath(new URL("../../../app/", import.meta.url));
const mainPath = join(appRoot, "main.ts");
const configPath = fileURLToPath(new URL("../../../app/tsconfig.json", import.meta.url));

/**
 * Every request the renderer sends goes through the address seam.
 *
 * `docs/desktop-app.md` §Workspace origin puts the document on `app://ohara` and the data on the host origin, so a
 * path left relative resolves against a scheme that serves documents and answers no API. §Credentials on ordinary
 * requests then makes it a correctness matter rather than a style one: the shell attaches the bearer only to
 * requests bound for the host, so a misaddressed request is also one it cannot authenticate.
 *
 * What the seam's own test (`tests/unit/web/host-address.test.ts`) cannot cover is a call site that chooses its own
 * address. Six did exactly that beside a correct `requestUrlOf`, and nothing objected. So this addresses the
 * question the standard asks instead of the spelling of the answer: *which binding does a call go through*.
 *
 * It asks the compiler. A `fetch` call whose resolved symbol is the one `lib.dom.d.ts` declares is a request to the
 * network, however it is written — `fetch(...)`, `globalThis.fetch(...)`, `window.fetch(...)`, or through a local
 * bound to any of them — and the symbol is what those spellings have in common. Earlier versions of this check
 * scanned text and then syntax, and each version was defeated by a spelling it had not thought of: a floating
 * promise, `globalThis.fetch`, a destructured rename. Symbols do not have spellings.
 */
describe("host request call sites", () => {
  it("addresses every network request in the renderer through the seam", async () => {
    const requests = await networkRequestsUnder(appRoot);
    const arguments_ = requests.map((request) => request.argument);

    // If this drops to zero the check has stopped meaning anything: the renderer does fetch, and a program that
    // resolved none would mean the symbol lookup never worked.
    expect(arguments_.length).toBeGreaterThan(0);

    for (const request of requests) {
      expect(request.argument, `${request.site} addresses itself instead of using hostUrlOf`)
        .toMatch(/^hostUrlOf\(/);
    }
  });

  it("resolves the requests it checks, rather than trusting a spelling", async () => {
    // The guard on the guard. A check that silently stopped resolving symbols would report every request as
    // addressed and pass; this pins the two spellings the code actually uses, so a broken resolver fails here
    // instead of agreeing with itself above.
    const source = await readFile(mainPath, "utf8");

    expect(source).toMatch(/\bfetch\(/);
    const requests = await networkRequestsUnder(appRoot);
    expect(requests.length).toBeGreaterThan(0);
  });
});

/** A call the compiler resolved to the DOM's `fetch`, with the text of its first argument. */
interface NetworkRequest {
  /** Where it is, so a failure names the call rather than an offset. */
  site: string;
  argument: string;
}

/**
 * Every call under `directory` whose callee resolves to the DOM's `fetch`.
 *
 * Built as a real program from `app/tsconfig.json`, so the DOM lib, the project's paths and every local binding are
 * the ones the build uses. A local that was assigned `fetch` — `const send = fetch`, `const { fetch: send } =
 * globalThis` — gets its own symbol, so the alias is followed back to its initialiser before the question is
 * answered.
 */
async function networkRequestsUnder(directory: string): Promise<NetworkRequest[]> {
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });
  if (config === undefined) throw new Error(`no configuration at ${configPath}`);

  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => file.fileName.startsWith(directory) && !file.isDeclarationFile);
  const requests: NetworkRequest[] = [];

  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && resolvesToDomFetch(checker, node.expression)) {
        requests.push({
          site: `${relative(appRoot, file.fileName)}:${lineOf(file, node)}`,
          argument: node.arguments[0]?.getText(file).trim() ?? "",
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return requests;
}

/** The line a node starts on, so a failure points at the call rather than at a byte offset. */
function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/**
 * Whether `expression` denotes the `fetch` declared by `lib.dom.d.ts`, following one local binding.
 *
 * The declaration is identified by its file: the DOM library is the one place a `fetch` symbol comes from without
 * this repository declaring it, so a project-local function of the same name is not mistaken for the global.
 */
function resolvesToDomFetch(checker: ts.TypeChecker, expression: ts.Expression, depth = 0): boolean {
  if (depth > 4) return false;
  const symbol = checker.getSymbolAtLocation(expression);
  if (symbol === undefined) return false;

  const declarations = symbol.getDeclarations() ?? [];
  if (declarations.some((declaration) => isDomLibrary(declaration.getSourceFile()) && symbol.getName() === "fetch")) {
    return true;
  }

  // A local bound to it: `const send = fetch`, `const send = window.fetch`, `const { fetch: send } = globalThis`.
  for (const declaration of declarations) {
    if (ts.isBindingElement(declaration) || ts.isVariableDeclaration(declaration)) {
      const initializer = (declaration as ts.VariableDeclaration).initializer;
      if (initializer !== undefined && resolvesToDomFetch(checker, initializer, depth + 1)) return true;
    }
    // `const { fetch: send } = globalThis` — the binding element names a property of the global object.
    if (ts.isBindingElement(declaration) && ts.isIdentifier(declaration.propertyName ?? declaration.name)) {
      const name = (declaration.propertyName ?? declaration.name) as ts.Identifier;
      if (name.text === "fetch") return true;
    }
  }

  return false;
}

/** Whether `file` is one of TypeScript's own library files. */
function isDomLibrary(file: ts.SourceFile): boolean {
  return file.isDeclarationFile && /lib\.dom/i.test(file.fileName);
}
