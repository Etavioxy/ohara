/**
 * The entry the Agent's shell finds on `PATH`.
 *
 * `docs/tool-execution.md` §Invocation entry: `_` is "on the Agent's `PATH` and never on the
 * user's", so installing O'Hara adds no `PATH` entry to the user's shell. The host therefore
 * prepares the entry itself, in its own runtime directory, and prefixes only its own
 * environment — the one its shell commands inherit.
 *
 * These checks observe the one boundary those callers see: the file that appeared, whether the
 * shell can run it, and what the environment it is prefixed onto says. Nothing here reads the
 * module's internals.
 */

import { mkdtemp, readFile, rm, stat, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { interpreterScriptOf, prepareAgentPathEntry } from "../../../src/cli/agent-path-entry.js";

const roots: string[] = [];

async function runtimeDirectory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-agent-path-"));
  roots.push(dir);
  return join(dir, "runtime");
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * A stand-in for the host executable that reports the argv it was handed.
 *
 * The entry's whole job is to reach the host with `tool` and the caller's own arguments, so the
 * argv is the observable. A real `ohara` would resolve a catalog and run a command; that is the
 * other side of this boundary and has its own checks.
 */
async function recordingExecutable(directory: string): Promise<string> {
  await writeFile(join(directory, "recording-host"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  return join(directory, "recording-host");
}

/** Runs the prepared entry the way a shell would, with `PATH` as the host left it. */
async function runEntry(environment: NodeJS.ProcessEnv, args: string[]): Promise<{ code: number | null; stdout: string }> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    // `_` by bare name: the point of the check is that the shell finds it on the `PATH` the host
    // prepared, not that a path this test already knows works.
    const child = spawn("_", args, { env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.on("error", () => resolve({ code: null, stdout: "" }));
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

describe("prepareAgentPathEntry", () => {
  it("prepares an entry that runs the host's tool subcommand with the caller's arguments", async () => {
    const runtime = await runtimeDirectory();
    const working = await mkdtemp(join(tmpdir(), "ohara-agent-path-work-"));
    roots.push(working);
    const executable = await recordingExecutable(working);
    const environment: NodeJS.ProcessEnv = { PATH: process.env["PATH"] ?? "" };

    const entryDirectory = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: executable,
      mainScript: undefined,
      environment,
    });

    const run = await runEntry(environment, ["finance/tax/e-tax", "submit", "return.csv"]);

    // The entry is on the PATH this environment carries, and it reaches the host as `tool`.
    expect(run.stdout).toBe("tool\nfinance/tax/e-tax\nsubmit\nreturn.csv\n");
    expect(environment["PATH"]?.split(delimiter)[0]).toBe(entryDirectory);
  });

  it("writes the entry executable and not readable by anyone else", async () => {
    const runtime = await runtimeDirectory();
    const environment: NodeJS.ProcessEnv = { PATH: "" };

    const entryDirectory = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: "/opt/ohara/ohara",
      mainScript: undefined,
      environment,
    });

    // The data root is the user's own; an entry another account could rewrite would be a way
    // to run their code as this user.
    const mode = (await stat(join(entryDirectory, "_"))).mode & 0o777;
    expect(mode).toBe(0o700);
  });

  it("quotes an executable path that carries a quote", async () => {
    const runtime = await runtimeDirectory();
    const working = await mkdtemp(join(tmpdir(), "ohara-agent-path-quoted-"));
    roots.push(working);
    // The installed bundle is `O'Hara.app`, so this is the ordinary case on macOS rather than a
    // contrived one: an unquoted path would end the argument list inside the name.
    const directory = join(working, "O'Hara");
    await import("node:fs/promises").then((fs) => fs.mkdir(directory, { recursive: true }));
    const executable = await recordingExecutable(directory);
    const environment: NodeJS.ProcessEnv = { PATH: process.env["PATH"] ?? "" };

    const entryDirectory = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: executable,
      mainScript: undefined,
      environment,
    });

    const run = await runEntry(environment, ["law/copyright/article-15"]);

    expect(run.stdout).toBe("tool\nlaw/copyright/article-15\n");
  });

  it("reaches the same executable when the host runs under an interpreter", async () => {
    const runtime = await runtimeDirectory();
    const working = await mkdtemp(join(tmpdir(), "ohara-agent-path-node-"));
    roots.push(working);
    // The npm channel has no compiled binary: `main.js` is the entry and the interpreter is what
    // runs it, so the prepared entry names both.
    const executable = join(working, "node");
    await writeFile(
      executable,
      '#!/bin/sh\nshift\nprintf "%s\\n" "$@"\n',
      { mode: 0o700 },
    );
    await chmod(executable, 0o700);
    const mainScript = join(working, "dist", "cli", "main.js");
    const environment: NodeJS.ProcessEnv = { PATH: process.env["PATH"] ?? "" };

    const entryDirectory = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: executable,
      mainScript,
      environment,
    });

    const run = await runEntry(environment, ["money/accounts", "list"]);

    // The stub drops its first argument the way `node <script>` consumes one, so what comes back
    // is the argv the host would see: `tool` and the caller's own arguments, with the script
    // already taken. A script that passed the path as an argument would show it here instead.
    expect(run.stdout).toBe("tool\nmoney/accounts\nlist\n");
    expect(await readFile(join(entryDirectory, "_"), "utf8")).toContain(mainScript);
  });

  it("adds the directory to PATH once, even across a restart", async () => {
    const runtime = await runtimeDirectory();
    const environment: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };

    const first = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: "/opt/ohara/ohara",
      mainScript: undefined,
      environment,
    });
    // A second host on the same root rewrites the entry and prefixes the same directory; an
    // entry appended per start would grow the PATH of every command the Agent runs.
    prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: "/opt/ohara/ohara",
      mainScript: undefined,
      environment,
    });

    expect(environment["PATH"]).toBe(`${first}${delimiter}/usr/bin:/bin`);
  });

  it("replaces a stale entry rather than keeping what an earlier host wrote", async () => {
    const runtime = await runtimeDirectory();
    const environment: NodeJS.ProcessEnv = { PATH: "" };

    prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: "/opt/older/ohara",
      mainScript: undefined,
      environment,
    });
    // The bundle moves between versions, and the data root outlives any one of them: an entry
    // that kept naming the old path would run a host that is no longer installed.
    const entryDirectory = prepareAgentPathEntry({
      runtimeDirectory: runtime,
      executablePath: "/opt/newer/ohara",
      mainScript: undefined,
      environment,
    });

    const written = await readFile(join(entryDirectory, "_"), "utf8");
    expect(written).toContain("/opt/newer/ohara");
    expect(written).not.toContain("/opt/older/ohara");
  });
});

/**
 * Which script an interpreter was asked to run, from the two names it reports.
 *
 * A compiled executable is its own program: it reports `process.argv[0]` as the name it was
 * invoked under and its own path as `process.execPath`. An interpreter running a script reports
 * the interpreter for both, and the script in `process.argv[1]`.
 *
 * Getting this wrong is not cosmetic. Bun's compiled mode puts the script inside a virtual
 * archive (`/$bunfs/root/ohara`) that exists only to that process, so an entry that passed it to
 * the compiled binary would make it read the archive path as its subcommand:
 * `{"code":"malformed_arguments","message":"unknown subcommand: /$bunfs/root/ohara"}`.
 */
describe("interpreterScriptOf", () => {
  it("names no script when the executable is the program itself", () => {
    // The observed names of a compiled binary: the launcher, its archive-internal script, and the
    // real file it is running from.
    expect(
      interpreterScriptOf({ argv0: "bun", argv1: "/$bunfs/root/ohara", executablePath: "/Applications/O'Hara.app/Contents/Resources/ohara/ohara" }),
    ).toBeUndefined();
  });

  it("names the script when an interpreter is what runs the entry", () => {
    // The npm channel: `node .../dist/cli/main.js`, where the interpreter is both names.
    expect(
      interpreterScriptOf({
        argv0: "/opt/homebrew/bin/node",
        argv1: "/opt/homebrew/lib/node_modules/ohara/dist/cli/main.js",
        executablePath: "/opt/homebrew/bin/node",
      }),
    ).toBe("/opt/homebrew/lib/node_modules/ohara/dist/cli/main.js");
  });

  it("names no script when the host was started with no arguments at all", () => {
    expect(interpreterScriptOf({ argv0: "/usr/local/bin/ohara", argv1: undefined, executablePath: "/usr/local/bin/ohara" }))
      .toBeUndefined();
  });
});
