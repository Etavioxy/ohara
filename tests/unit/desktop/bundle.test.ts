import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");

/**
 * The packaged bundle, as its configuration states it.
 *
 * `docs/build-and-distribution.md` §Desktop bundle fixes the layout: `Contents/Resources/ohara/ohara` is the
 * host binary and `Contents/Resources/ohara/app/dist/` the workspace. The level matters both ways — the host
 * resolves `app/dist` beside its executable and the shell serves the same directory — so flattening it breaks
 * the two readers at once, and the failure presents as a blank window rather than as a startup error.
 *
 * These assertions read the configuration rather than the built artifact: building a `.app` needs a Bun
 * compile and electron-builder's download step, which a unit lane cannot depend on. What they can establish is
 * that the configuration names the right files at the right level, and that the build command produces them
 * first.
 */
/**
 * The scalar a YAML line holds, without its quoting.
 *
 * The configuration quotes anything starting with `!` — `- '!src'` — because the character is a tag indicator.
 * A reader that compares the raw text against `!src` fails to match, and the check that uses it passes for the
 * wrong reason: this is exactly how the exclusion assertion was vacuous before.
 */
function scalarOf(raw: string): string {
  const value = raw.replace(/\s+#.*$/, "").trim();
  const quoted = /^'(.*)'$/.exec(value) ?? /^"(.*)"$/.exec(value);
  return (quoted?.[1] ?? value).trim();
}

/** The list items under one top-level key, as the values they name. */
function entriesUnder(config: string, key: string): string[] {
  const block = new RegExp(`^${key}:\\s*$`, "m").test(config) ? config.split(new RegExp(`^${key}:\\s*$`, "m"))[1] ?? "" : "";
  const items: string[] = [];
  for (const line of block.split("\n")) {
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (item === null) {
      // A blank line or a comment does not end the list; a new top-level key does.
      if (/^\S/.test(line) && line.trim() !== "") break;
      continue;
    }
    items.push(scalarOf(item[1]!));
  }
  return items;
}

describe("the desktop bundle", () => {
  async function bundleConfiguration(): Promise<string> {
    return await readFile(join(root, "desktop", "electron-builder.yml"), "utf8");
  }

  it("puts the host binary and the workspace under one resource directory", async () => {
    const config = await bundleConfiguration();

    // `extraResources` is how electron-builder copies files outside the app archive; the `to` value is the path
    // relative to `Contents/Resources`. Each entry is a `from`/`to` pair, so they are read as pairs rather than by
    // matching one key and then the next anywhere after it.
    const entries = [...config.matchAll(/-\s*from:\s*(\S+)[\s\S]*?to:\s*(\S+)/g)].map((match) => ({
      from: match[1]!,
      to: match[2]!,
    }));
    const destinationOf = (from: string): string | undefined => entries.find((entry) => entry.from === from)?.to;

    // `from` is resolved against this package's directory, so the sources are the artifacts the repository's own
    // build commands write at its root — not copies kept beside the shell.
    expect(resolve(join(root, "desktop"), "../dist/ohara")).toBe(join(root, "dist", "ohara"));
    expect(destinationOf("../dist/ohara"), "the host binary is not copied to Resources/ohara/ohara").toBe(
      "ohara/ohara",
    );
    expect(destinationOf("../app/dist"), "the workspace is not copied to Resources/ohara/app/dist").toBe(
      "ohara/app/dist",
    );
  });

  it("excludes source, tests and documents from the bundle", async () => {
    // §Desktop bundle: "the bundle carries no `src/`, `tests/` or `docs/`". The npm package ships them as
    // implementation contracts; the application must not.
    //
    // Asserted as the presence of the exclusions rather than as the absence of the names. The version before this
    // one looked for a line naming a directory and did not strip YAML's quotes, so `- '!src'` went unmatched and
    // the check passed whether the exclusion was there or not — the failure shape this repository keeps finding,
    // a test whose assertion cannot disagree with the code.
    const entries = entriesUnder(await bundleConfiguration(), "files");

    for (const excluded of ["src", "tests", "docs"]) {
      // An entry starting with `!` is an exclusion in electron-builder's file list.
      expect(entries, `the bundle does not exclude ${excluded}`).toContain(`!${excluded}`);
    }
  });

  it("declares ad-hoc signing rather than requiring a Developer ID", async () => {
    // `docs/build-and-distribution.md`: a bundle without Developer ID signing "opens only after the user allows
    // it in system settings", and this build takes that path deliberately.
    const config = await bundleConfiguration();

    expect(config).toMatch(/identity:\s*null/);
    expect(config).not.toMatch(/notarize:\s*true/);
  });

  it("builds the two artifacts before it packages them", async () => {
    // A packaging command that reads `dist/ohara` and `app/dist` without producing them packages whichever
    // copies happen to be on disk — the same staleness the repository removed from `prepack`.
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const desktopPkg = JSON.parse(await readFile(join(root, "desktop", "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    // The packaging itself belongs to the desktop package; the root command is the one a person types, so it has
    // to reach it *and* produce both artifacts first.
    const packaging = Object.entries(pkg.scripts).find(([, command]) => command.includes("desktop run package"));

    expect(packaging, "no root command runs the desktop package step").toBeDefined();
    const [, command] = packaging!;
    expect(command).toContain("build:binary");
    expect(desktopPkg.scripts["package"]).toContain("electron-builder");
  });

  it("keeps the packaged output out of version control", async () => {
    // A `.app` is dozens of megabytes of generated files; committing it would make every clone carry them.
    const ignore = await readFile(join(root, ".gitignore"), "utf8");

    expect(ignore).toMatch(/^desktop\/release\/?$/m);
  });

  it("produces the artifacts the configuration copies", async () => {
    // The two `from` paths have to be real build outputs, not names that radius nothing. This is the check the
    // `.app` assertions cannot make in a unit lane: that the sources exist at the configured level.
    const host = await stat(join(root, "dist", "ohara"));
    const workspace = await readFile(join(root, "app", "dist", "index.html"), "utf8");

    expect(host.isFile()).toBe(true);
    expect(workspace).toContain("ohara-host-origin");
  });
});

describe("the exclusion check itself", () => {
  it("reads a quoted YAML scalar as the value it names", () => {
    // The reader is part of the check, so it is checked: the version this replaced compared raw text and could
    // not match `- '!src'`, which is how the bundle assertions passed whether the exclusions were there or not.
    // The argument is what follows `- `, which is how `entriesUnder` calls it.
    expect(scalarOf("'!src'")).toBe("!src");
    expect(scalarOf('"!tests"')).toBe("!tests");
    expect(scalarOf("dist/**   # the compiled shell")).toBe("dist/**");
    expect(scalarOf("package.json")).toBe("package.json");
  });

  it("stops at the next top-level key", () => {
    const config = ["files:", "  - dist/**", "  - '!src'", "mac:", "  identity: null"].join("\n");

    expect(entriesUnder(config, "files")).toEqual(["dist/**", "!src"]);
  });
});
