import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const mainPath = fileURLToPath(new URL("../../../app/main.ts", import.meta.url));
const appRoot = fileURLToPath(new URL("../../../app/", import.meta.url));

/**
 * No HTTP request in the renderer bypasses the address seam.
 *
 * The contract — a host path comes back absolute against the host — is established at the seam by
 * `tests/unit/web/host-address.test.ts`. What that cannot cover is a call site written afterwards that addresses
 * itself: the seam stays correct and is simply not consulted.
 *
 * That happened here. `bc22a84` fixed six relative `fetch` calls that had sat beside a correct `requestUrlOf`, and
 * what let them survive is that nothing said a call site may not choose its own address. So this asserts the one
 * structural fact that would have caught them: every call to the global `fetch` passes the seam's answer.
 *
 * Read through the TypeScript parser rather than by pattern. Three earlier versions of this were regexes, and each
 * was wrong in a way a regex is always wrong: one missed a floating (non-awaited) call, one counted
 * `fetch(key): Promise<string>` — an injected dependency the query cache declares — as a network call, one could
 * not see `fetch(` written inside a comment or a string. A parse has none of those failure modes, and it costs the
 * compiler this repository already depends on.
 *
 * What a parse still cannot follow is a rename, so the one way to make this check blind is refused outright: the
 * global `fetch` is not re-bound to another name anywhere in this file.
 */
describe("host request call sites", () => {
  it("addresses every global fetch through the seam", async () => {
    const calls = fetchCallsIn(await readFile(mainPath, "utf8"));
    const arguments_ = calls.map((call) => call.argument);

    // If this drops to zero the check has stopped meaning anything.
    expect(arguments_.length).toBeGreaterThan(0);

    for (const argument of arguments_) {
      expect(argument, "a fetch addresses itself instead of using hostUrlOf").toMatch(/^hostUrlOf\(/);
    }
  });

  it("does not re-bind the global fetch to another name", async () => {
    // `const send = fetch` would let a call address itself under a name this file does not know to look for. There
    // is no reason to alias it: the one seam takes the path and answers the URL, so an alias only exists to avoid
    // it.
    const aliases = fetchAliasesIn(await readFile(mainPath, "utf8"));

    expect(aliases).toEqual([]);
  });

  it("is the only module in the renderer that fetches", async () => {
    // A second module with its own `fetch` would need its own copy of the address decision, which is how six
    // relative calls came to exist beside a correct one.
    const others = await rendererModulesThatFetch();

    expect(others).toEqual([]);
  });
});

/** A call to the global `fetch`, with the text of its first argument. */
interface FetchCall {
  argument: string;
}

/**
 * Every call to the global `fetch` in `source`, parsed.
 *
 * A declaration is not a call: `fetch(key: QueryCacheKey): Promise<string>` declares a dependency the query cache
 * receives, and `async fetch(key) { … }` declares a method. Neither is a `CallExpression`, so neither appears —
 * that is the whole reason for parsing.
 */
function fetchCallsIn(source: string): FetchCall[] {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS);
  const calls: FetchCall[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.Identifier
      && (node.expression as ts.Identifier).text === "fetch") {
      calls.push({ argument: node.arguments[0]?.getText(file).trim() ?? "" });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  return calls;
}

/** Every module under `app/` that calls the global `fetch`. */
async function rendererModulesThatFetch(): Promise<string[]> {
  const found: string[] = [];

  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
      // The entry point is the one module allowed to fetch; it is checked by the case above.
      if (path === mainPath) continue;
      if (fetchCallsIn(await readFile(path, "utf8")).length > 0) found.push(relative(appRoot, path));
    }
  };
  await walk(appRoot);

  return found;
}

/**
 * Names `fetch` is bound to, other than itself — `const send = fetch`, `globalThis.fetch` destructured, and the
 * same through a namespace.
 *
 * A rename is not a defect on its own, but it is the one change that makes the checks above stop seeing a call, so
 * it is refused rather than followed.
 */
function fetchAliasesIn(source: string): string[] {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS);
  const aliases: string[] = [];

  /** Whether `node` names the global `fetch`, directly or through `globalThis`. */
  const isFetch = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === "fetch")
    || (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === "globalThis" && node.name.text === "fetch");

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined && isFetch(node.initializer)
      && ts.isIdentifier(node.name)) {
      aliases.push(node.name.text);
    }
    if (ts.isPropertyAssignment(node) && isFetch(node.initializer) && ts.isIdentifier(node.name)) {
      aliases.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  return aliases;
}
