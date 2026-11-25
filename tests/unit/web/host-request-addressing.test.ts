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
 * structural fact that would have caught them: every `await fetch` in this file passes the seam's answer.
 *
 * Scoped to HTTP. The observation socket is a different transport — it rewrites the URL's protocol to `ws:` —
 * and its origin argument is already the host the caller resolved.
 */
describe("host request call sites", () => {
  it("addresses every await fetch through the seam", async () => {
    const source = await readFile(mainPath, "utf8");
    const arguments_ = [...source.matchAll(/\bawait fetch\(\s*([\s\S]{0,40})/g)].map((match) => match[1] ?? "");

    // If this drops to zero the check has stopped meaning anything.
    expect(arguments_.length).toBeGreaterThan(0);

    for (const argument of arguments_) {
      expect(argument, "a fetch addresses itself instead of using hostUrlOf").toMatch(/^hostUrlOf\(/);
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
      // The seam's own module and a type-only declaration are not call sites; a bare `fetch(` is.
      if (/\bawait fetch\(/.test(source)) found.push(relative(appRoot, path));
    }
  };
  await walk(appRoot);
  return found;
}
