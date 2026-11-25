#!/usr/bin/env node
/**
 * `_`: the invocation entry for managed CLIs.
 *
 * A single executable on `PATH`, equivalent to `ohara tool`. It takes the
 * classification path as its first argument, so the shell never parses the path
 * and a file placed at a matching relative path is never executed.
 *
 * `docs/tool-execution.md` §Invocation entry makes the two "the same invocation", so this entry point
 * answers the same way the subcommand does: the same catalog, the same refusals, and the same exit
 * status for each. The status comes from the refusal's own code rather than from a constant here,
 * because a constant would say one thing about every kind of failure — a path that cannot be parsed
 * reported as a rejected action, when `docs/run-lifecycle.md` §Run Executable gives malformed
 * arguments their own status.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { InvocationEntry } from "../tools/invocation-entry-runner.js";
import { loadCatalogView } from "../tools/catalog-view.js";
import { resolveDataRoot } from "../storage/layout.js";
import { EXIT_CODES, statusOfFailure } from "./run-executable.js";

const [path, ...argv] = process.argv.slice(2);

if (path === undefined) {
  process.stderr.write("usage: _ <catalog-path> [args...]\n");
  process.exitCode = EXIT_CODES.malformed;
} else {
  // The catalog and the execution scope are read from the host's configuration, inside the `try`
  // because the read can fail. An empty catalog is the ordinary state of a machine with no managed CLI
  // registered yet — `docs/tool-execution.md` §Existing tools and CLI discovery — but a root or a
  // category this host cannot read is a catalog it did not see, and that document requires it
  // reported. Outside the `try` it would be a bare stack and the interpreter's own exit code, which
  // says nothing about the catalog.
  try {
    // The same root `ohara tool` reads: the data root's `toolset/`, resolved the way the CLI resolves
    // it — `XDG_DATA_HOME` and `OHARA_DATA_ROOT` included — because a second derivation would let the
    // two entry points address different catalogs, which is what a hard-coded home directory did.
    const view = loadCatalogView(
      process.env["OHARA_TOOLSET_ROOT"]
        ?? join(resolveDataRoot(process.env, homedir(), process.env["OHARA_DATA_ROOT"]), "toolset"),
    );
    const entry = new InvocationEntry(view);
    // No execution is named, so there is no execution scope to pass, and passing one derived from this
    // catalog would admit by construction everything it lists. `docs/tool-execution.md` §Invocation entry
    // has `_` check the path against the execution's `commandPaths`; that is unimplemented here, which is
    // the phase's open gap rather than a check faked with a permissive scope.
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
      // `docs/tool-execution.md` §Invocation entry: the two entry points "are the same invocation", and
      // a child ended by a signal has no exit code. `ohara tool` reports that as a rejected action
      // rather than letting the absent status read as success here; `null` assigned to `exitCode` is
      // ignored by the interpreter, which is the failure this says out loud.
      process.exitCode = result.exitCode ?? EXIT_CODES.rejected;
    }
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = statusOfFailure(error).exitCode;
  }
}
