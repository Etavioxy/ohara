import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mainPath = fileURLToPath(new URL("../../../app/main.ts", import.meta.url));

/**
 * No HTTP request in the entry point bypasses the address seam.
 *
 * The contract — a host path comes back absolute against the host — is established at the seam by
 * `tests/unit/web/host-address.test.ts`. What that cannot cover is a call site written afterwards that addresses
 * itself: the seam stays correct and is simply not consulted.
 *
 * That happened here. `bc22a84` fixed six relative `fetch` calls that had sat beside a correct `requestUrlOf`, and
 * what let them survive is that nothing said a call site may not choose its own address. So this asserts the one
 * structural fact that would have caught them: every call to the global `fetch` in this file passes the seam's
 * answer.
 *
 * Every call, not every `await fetch`: a floating promise is the same mistake with the result dropped, and an
 * earlier version of this check would have missed it. The object literal's `async fetch(key)` in this file is a
 * method of the query cache, not a network call, and is excluded by that shape alone.
 *
 * Scoped to HTTP. The observation socket is a different transport — it rewrites the URL's protocol to `ws:` —
 * and its origin argument is already the host the caller resolved.
 */
describe("host request call sites", () => {
  it("addresses every global fetch through the seam", async () => {
    const source = await readFile(mainPath, "utf8");
    const arguments_ = callsToFetchIn(source).map((at) => source.slice(at + "fetch(".length, at + "fetch(".length + 40));

    // If this drops to zero the check has stopped meaning anything.
    expect(arguments_.length).toBeGreaterThan(0);

    for (const argument of arguments_) {
      expect(argument, "a fetch addresses itself instead of using hostUrlOf").toMatch(/^\s*hostUrlOf\(/);
    }
  });

  it("is the only place in the renderer that fetches", async () => {
    // A second module with its own `fetch` would need its own copy of the address decision, which is how the six
    // relative calls came to exist beside a correct one.
    const others = await rendererModulesThatFetch();

    expect(others).toEqual([]);
  });
});

/** Every module under `app/` other than the entry point that calls the global `fetch`. */
async function rendererModulesThatFetch(): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const { join, relative } = await import("node:path");
  const appRoot = fileURLToPath(new URL("../../../app/", import.meta.url));

  const found: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
      if (path === mainPath) continue;
      const source = await readFile(path, "utf8");
      // The same shape as above: a call to the global, whichever way its result is used.
      if (callsToFetchIn(source).length > 0) found.push(relative(appRoot, path));
    }
  };
  await walk(appRoot);
  return found;
}

/**
 * Offsets of calls to the global `fetch` in `source`.
 *
 * Not a regex test on the name, because the name is also a declaration: `app/link/query-cache.ts` declares
 * `fetch(key: QueryCacheKey): Promise<string>` as an injected dependency, and `app/main.ts` has an `async fetch`
 * method. Both are excluded by shape rather than by filename — a declaration's argument list is followed by a
 * return type or a body, and a call's is followed by a comma or a closing paren. Matching only `await fetch` was
 * an earlier version of this and would have missed a floating promise, which is the same defect with the result
 * dropped.
 */
function callsToFetchIn(source: string): number[] {
  const offsets: number[] = [];
  for (const match of source.matchAll(/(?<![\w.$])fetch\(/g)) {
    const at = match.index ?? 0;
    const before = source.slice(Math.max(0, at - 8), at);
    // `async fetch(key) {` — a method being declared.
    if (/\basync\s+$/.test(before)) continue;
    // A declaration's parameter list is followed by `:` (an interface member) — skip it.
    const close = source.indexOf(")", at);
    const next = close === -1 ? "" : source.slice(close + 1).trimStart()[0] ?? "";
    if (next === ":") continue;
    offsets.push(at);
  }
  return offsets;
}
