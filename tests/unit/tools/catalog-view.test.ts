import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCatalogView } from "../../../src/tools/catalog-view.js";

/**
 * A missing toolset root and an empty one.
 *
 * `docs/tool-execution.md` §Existing tools and CLI discovery: "The toolset root is the `toolset/`
 * directory under the data root... A root that does not exist reads as no registered entries: a
 * data root with no managed CLI registered yet is a normal starting state, not a fault. A root that
 * exists but holds no entries reads as empty too. The host neither creates the directory on the
 * user's behalf nor refuses to start because it is empty."
 *
 * So the two states are one answer, and the answer is a catalog with nothing in it — not an error,
 * and not a host that will not start. A root that cannot be read for another reason is still an
 * error: permission denied is not a catalog with no entries, and reporting it as one would hide a
 * data root the host cannot use.
 */
const roots: string[] = [];

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-catalog-view-"));
  roots.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("a toolset root with nothing registered", () => {
  it("reads a root that does not exist as no entries", async () => {
    const directory = await root();
    const view = loadCatalogView(join(directory, "toolset"));

    expect(view.executables.size).toBe(0);
    expect(view.categories.size).toBe(0);
    expect(view.commandPaths).toEqual([]);
    // The scope admits exactly what the catalog contains, so an empty catalog admits no path.
    expect(view.scope.resourceClasses).toEqual([]);
  });

  it("reads a root that exists but holds no entries the same way", async () => {
    const directory = await root();
    const toolset = join(directory, "toolset");
    await mkdir(toolset);

    const view = loadCatalogView(toolset);

    expect(view.executables.size, "an empty root answered differently from a missing one").toBe(0);
    expect(view.categories.size).toBe(0);
    expect(view.commandPaths).toEqual([]);
  });

  it("still finds an executable filed under a category", async () => {
    // The two empty cases above must not be reached by swallowing every read: a root that does have
    // entries is still walked, so an implementation that answered "empty" unconditionally would be
    // caught here rather than passing as tolerant.
    const directory = await root();
    const toolset = join(directory, "toolset");
    await mkdir(join(toolset, "finance", "tax"), { recursive: true });
    await writeFile(join(toolset, "finance", "tax", "e-tax"), "#!/bin/sh\nexit 0\n");

    const view = loadCatalogView(toolset);

    expect([...view.executables]).toEqual(["finance/tax/e-tax"]);
    expect(view.categories.has("finance")).toBe(true);
    expect(view.commandPaths).toContain("finance/tax/*");
  });

  it("reports a root it may not read rather than calling it empty", async () => {
    // A permission failure is not the normal starting state: the host can see that the directory is
    // there and cannot enter it, and answering "no entries" would report a usable catalog for a data
    // root this process cannot use. The mode is restored so the temporary directory can be removed.
    const directory = await root();
    const toolset = join(directory, "toolset");
    await mkdir(toolset);
    await chmod(toolset, 0o000);
    try {
      expect(() => loadCatalogView(toolset)).toThrow();
    } finally {
      await chmod(toolset, 0o700);
    }
  });
});
