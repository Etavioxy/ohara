/**
 * Prepares the invocation entry the Agent's shell finds, without touching the user's shell.
 *
 * [tool-execution](../../docs/tool-execution.md) §Invocation entry: "`_` is a single executable…
 * It is on the Agent's `PATH` and never on the user's: the host prepares the entry inside the
 * session environment the Agent's shell commands run in." The session environment is
 * `getShellEnv()`, which is this host process's own environment plus the SDK's own `bin`
 * directory — so a directory this host prefixes onto its `process.env.PATH` is exactly the
 * environment an Agent's shell command inherits, and nothing else on the machine sees it.
 *
 * [storage](../../docs/storage.md) §Runtime directory owns the location: `runtime/` is "the only
 * place a host publishes its own state to other processes", mode `0700`, and its contents follow
 * the host process. An entry that names the executable which is running is that kind of state, so
 * it belongs there rather than in a directory of its own. The `bin/` level keeps it out of the
 * directory that also holds the host credential: `PATH` search would otherwise range over the
 * files beside it.
 *
 * The entry is a two-line shell script rather than a symlink to `main.js`, because the two
 * distribution channels have different shapes: the compiled binary is its own executable, and the
 * npm package is `node` running `main.js`. Naming both in one script covers them without asking
 * which channel this is — [build-and-distribution](../../docs/build-and-distribution.md) §Package
 * manifest keeps `_` out of the manifest's `bin`, so a global install adds one command.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export interface AgentPathEntryLocations {
  /** The data root's `runtime/`, per [storage §Runtime directory](../../docs/storage.md#runtime-directory). */
  runtimeDirectory: string;
  /** The executable that is running; a compiled binary names itself here. */
  executablePath: string;
  /**
   * The compiled entry point when the host runs under an interpreter.
   *
   * Undefined for the compiled binary, whose `process.argv[1]` is inside the archive it was
   * compiled into and is not a file this script could pass to an interpreter.
   */
  mainScript: string | undefined;
  /** The environment to prefix the directory onto; the host passes its own `process.env`. */
  environment: NodeJS.ProcessEnv;
}

/**
 * Quotes one argument for `/bin/sh`.
 *
 * A single quote ends a single-quoted run, so the quote itself is closed, escaped and reopened.
 * The installed bundle is `O'Hara.app`, so a path carrying a quote is the ordinary case on macOS
 * rather than a contrived one.
 */
function quote(argument: string): string {
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}

/**
 * The script an interpreter was asked to run, or undefined when the executable is the program.
 *
 * A compiled executable is its own program and reports its own path as `process.execPath`, with
 * the name it was invoked under in `process.argv[0]`; an interpreter reports itself in both and
 * puts the script in `process.argv[1]`. The two channels are told apart by that difference and
 * not by "is `argv[1]` a file", because a compiled binary's `argv[1]` resolves *inside the
 * archive it was compiled into* — it answers `true` to `existsSync`, and passing it on would make
 * the binary read the archive path as its subcommand.
 */
export function interpreterScriptOf(names: {
  argv0: string | undefined;
  argv1: string | undefined;
  executablePath: string;
}): string | undefined {
  if (names.argv1 === undefined) return undefined;
  return names.argv0 === names.executablePath ? names.argv1 : undefined;
}

/**
 * Writes the entry and prefixes its directory onto `environment.PATH`.
 *
 * The rewrite is unconditional. A host that kept what an earlier one wrote would leave the entry
 * naming an executable that is no longer installed, because the data root outlives the bundle.
 * Prefixing is not unconditional: the directory is removed from wherever it already sits and put
 * at the front once, so a restarted host does not grow the `PATH` of every command it runs.
 *
 * @returns The directory the entry was written into, which is now `environment.PATH`'s first entry.
 */
export function prepareAgentPathEntry(locations: AgentPathEntryLocations): string {
  const entryDirectory = join(locations.runtimeDirectory, "bin");
  const { environment } = locations;
  // The path key is `Path` on some systems. Looking it up rather than spelling `PATH` keeps a
  // second, empty entry from appearing beside the one the platform reads.
  const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const current = environment[pathKey] ?? "";
  // The separator follows the platform the separator is defined by, not the environment it is
  // written into: a substitute environment carries no way to say which one it expects.
  const separator = process.platform === "win32" ? ";" : delimiter;
  const existing = current.split(separator).filter((entry) => entry.length > 0 && entry !== entryDirectory);
  environment[pathKey] = [entryDirectory, ...existing].join(separator);

  // Everything after `tool` is passed through verbatim, which is what
  // [tool-execution §Invocation entry](../../docs/tool-execution.md#invocation-entry) makes the
  // entry's contract; `exec` keeps the exit status the child's own rather than this script's.
  const command =
    locations.mainScript === undefined
      ? [locations.executablePath, "tool"]
      : [locations.executablePath, locations.mainScript, "tool"];
  const script = `#!/bin/sh\n# Written by O'Hara on every host start; it names the executable that is running.\nexec ${command.map(quote).join(" ")} "$@"\n`;
  mkdirSync(entryDirectory, { recursive: true, mode: 0o700 });
  // The entry is executed as this user, so it is theirs alone: a file another account could
  // rewrite would be a way to run their code as this user.
  writeFileSync(join(entryDirectory, "_"), script, { mode: 0o700 });

  return entryDirectory;
}
