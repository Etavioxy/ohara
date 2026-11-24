#!/usr/bin/env node
/**
 * `_`: the invocation entry for managed CLIs.
 *
 * A single executable on `PATH`, equivalent to `ohara tool`. It takes the
 * classification path as its first argument, so the shell never parses the path
 * and a file placed at a matching relative path is never executed.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { InvocationEntry } from "../tools/invocation-entry-runner.js";
import { loadCatalogView } from "../tools/catalog-view.js";
import { resolveDataRoot } from "../storage/layout.js";

const [path, ...argv] = process.argv.slice(2);

if (path === undefined) {
  process.stderr.write("usage: _ <catalog-path> [args...]\n");
  process.exitCode = 2;
} else {
  // The catalog and the execution scope are read from the host's configuration, inside the `try`
  // because the read can fail. An empty catalog is the ordinary state of a machine with no managed CLI
  // registered yet — `docs/tool-execution.md` §Existing tools and CLI discovery — but a root or a
  // category this host cannot read is a catalog it did not see, and that document requires it
  // reported. Outside the `try` it would be a bare stack and the interpreter's own exit code, which
  // says nothing about the catalog; inside, it exits 5 with the sentence naming what could not be read.
  try {
    // The same root `ohara tool` reads — `docs/tool-execution.md` §Invocation entry: the two "are the
    // same invocation". The root is the data root's `toolset/`, and the data root is resolved here the
    // way the CLI resolves it, `XDG_DATA_HOME` and `OHARA_DATA_ROOT` included: a second derivation would
    // let the two entry points address different catalogs, which is what a hard-coded home directory
    // did.
    const view = loadCatalogView(
      process.env["OHARA_TOOLSET_ROOT"]
        ?? join(resolveDataRoot(process.env, homedir(), process.env["OHARA_DATA_ROOT"]), "toolset"),
    );
    const entry = new InvocationEntry(view);
    const result = await entry.run(path, argv);
    if (result.kind === "category") {
      process.stdout.write(`${(result.children ?? []).join("\n")}\n`);
    } else {
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      // `docs/tool-execution.md` §Capability enforcement: "Output limits,
      // truncation flags and authorized result references apply to native tool
      // results as well as application tools." A caller that cannot see the flag
      // reads a cut result as the child's whole output.
      if (result.truncated === true) {
        process.stderr.write("\n[ohara: output truncated at the configured ceiling]\n");
      }
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 5;
  }
}
