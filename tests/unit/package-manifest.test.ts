/**
 * A global install adds one command, not two.
 *
 * `docs/build-and-distribution.md` §Package manifest lists `ohara` as the only `bin` entry, and
 * [tool-execution §Invocation entry](../../docs/tool-execution.md#invocation-entry) gives the
 * reason: `_` "is on the Agent's `PATH` and never on the user's". A manifest entry named `_` is
 * exactly what put it on the user's `PATH` — a package manager creates one command per `bin` key,
 * and `_` is a name the user's own shell already gives a meaning to.
 *
 * The manifest is read as data, the way a package manager reads it: the keys of `bin` are the
 * commands an install creates.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const packageRoot = join(import.meta.dirname, "..", "..");

describe("package manifest", () => {
  it("declares the subcommand surface as its only installed command", async () => {
    const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
      bin?: Record<string, string>;
    };

    expect(Object.keys(manifest.bin ?? {})).toEqual(["ohara"]);
  });

  it("keeps the invocation entry in the package, where the host prepares it from", async () => {
    // The command is not installed, but the file still ships: the host writes an entry that runs
    // it, so a tarball without it would prepare an entry that reaches nothing.
    const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
      files?: string[];
    };

    expect(manifest.files).toContain("dist");
  });
});
