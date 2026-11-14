import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL("../../../app/", import.meta.url));
const renderRoot = join(webRoot, "render");
const linkRoot = join(webRoot, "link");

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("client layer separation", () => {
  it("does not let app/link import app/render", async () => {
    const files = await filesUnder(linkRoot);

    for (const file of files) {
      const source = await readFile(file, "utf8");
      expect(source, `${relative(webRoot, file)} imports the render layer`).not.toMatch(/from\s+["'][^"']*render\//);
    }
  });

  it("lets app/render import only view-model.ts from app/link", async () => {
    const files = await filesUnder(renderRoot);

    for (const file of files) {
      const source = await readFile(file, "utf8");
      const imports = [...source.matchAll(/from\s+["']([^"']*link\/[^"']*)["']/g)].map((match) => match[1]!);
      for (const specifier of imports) {
        expect(specifier, `${relative(webRoot, file)} imports ${specifier}`).toMatch(/link\/view-model(\.ts)?$/);
      }
    }
  });

  it("keeps projection, reconnection, cursor and fetch logic out of render components", async () => {
    const files = await filesUnder(renderRoot);

    for (const file of files) {
      // Prose may name what the layer does not do; only code is judged.
      const source = stripComments(await readFile(file, "utf8"));
      for (const forbidden of [/\bapply\s*\(/, /\battach\s*\(/, /\bcursor\b/, /\bfetch\s*\(/]) {
        expect(source, `${relative(webRoot, file)} contains ${forbidden}`).not.toMatch(forbidden);
      }
    }
  });

  it("does not import a socket, projection store or HTTP client from the render layer", async () => {
    const files = await filesUnder(renderRoot);

    for (const file of files) {
      const source = await readFile(file, "utf8");
      for (const forbidden of ["observation-socket", "projection-store", "query-cache"]) {
        expect(source, `${relative(webRoot, file)} imports ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});

/** Removes block and line comments so prose about the boundary is not judged as code. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}
