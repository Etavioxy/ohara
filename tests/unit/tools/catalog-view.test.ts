import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CatalogViewError, loadCatalogView } from "../../../src/tools/catalog-view.js";

/**
 * A missing toolset root and an empty one.
 *
 * `docs/tool-execution.md` §Existing tools and CLI discovery: "A root that does not exist reads as no
 * registered entries: a data root with no managed CLI registered yet is a normal starting state, not
 * a fault. A root that exists but holds no entries reads as empty too. The host neither creates the
 * directory on the user's behalf nor refuses to start because it is empty."
 *
 * So the two states are one answer, and the answer is a catalog with nothing in it — not an error,
 * and not a host that will not start. A root whose listing fails for a reason that is *not* absence is
 * still reported: that is a data root the host cannot use, and answering "no entries" for it would
 * report a working catalog over a directory it never read.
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
    expect(view.declaredScope.resourceClasses).toEqual([]);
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

  it("reports a toolset path that is a regular file, rather than calling it empty", async () => {
    // `ENOTDIR` is not absence: something on the path is a file, so the root is not a directory at all.
    // `docs/tool-execution.md` §Existing tools and CLI discovery counts "a path the filesystem will not
    // address" as a catalog the host did not see — a host that read it as "no entries" would start on a
    // data root whose toolset path is a file.
    const directory = await root();
    const toolset = join(directory, "toolset");
    await writeFile(toolset, "not a directory\n");

    expect(() => loadCatalogView(toolset)).toThrow(CatalogViewError);
    expect(() => loadCatalogView(toolset)).toThrow(/cannot be read/);
  });

  it("leaves a command whose sidecar cannot be resolved without traits, without withdrawing the catalog", async () => {
    // `docs/tool-execution.md` §Command Traits: "A node whose traits cannot be resolved is unavailable
    // rather than defaulted to read-only." The consequence is on that node, so a sidecar that does not
    // parse or cannot be read leaves the catalog intact and that command unavailable.
    const directory = await root();
    const toolset = join(directory, "toolset");
    await mkdir(join(toolset, "finance"), { recursive: true });
    await writeFile(join(toolset, "finance", "e-tax"), "#!/bin/sh\nexit 0\n");
    await writeFile(join(toolset, "finance", "e-tax.traits.json"), "{ not json\n");
    // A second command whose sidecar path is a directory, so reading it fails rather than parsing.
    await writeFile(join(toolset, "finance", "i-tax"), "#!/bin/sh\nexit 0\n");
    await mkdir(join(toolset, "finance", "i-tax.traits.json"));

    const view = loadCatalogView(toolset);

    // Both commands are still discovered — one bad sidecar does not withdraw its neighbours — and
    // neither resolved traits it does not have. One assertion per fact: the two sidecars differ in
    // which read failed, not in what the catalog does about it.
    expect([...view.executables].sort()).toEqual(["finance/e-tax", "finance/i-tax"]);
    expect([...view.traits.keys()]).toEqual([]);
  });

  it("reports a root whose listing fails for a reason other than absence", async () => {
    // The failure has to be one this process reaches whatever privileges it runs with. Permission bits
    // are not that: a privileged runner reads a `0000` directory happily and the "unreadable" branch is
    // never entered, so the check would pass without exercising it. A name too long to address fails
    // the same way for every caller, and it is not the absent-root state the contract calls normal.
    const directory = await root();
    const unaddressable = join(directory, "a".repeat(300));

    expect(() => loadCatalogView(unaddressable)).toThrow(CatalogViewError);
    expect(() => loadCatalogView(unaddressable)).toThrow(/the toolset catalog cannot be read/);
    // And it reports, rather than returning the empty catalog it fell back to before: a caller that
    // received zero entries could not tell this from a machine with no managed CLI registered.
    let returned: unknown;
    try {
      returned = loadCatalogView(unaddressable);
    } catch {
      returned = "refused";
    }
    expect(returned, "an unreadable root answered with a catalog of zero entries").toBe("refused");
  });
});
