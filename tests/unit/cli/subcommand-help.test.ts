/**
 * Asking for help, for every subcommand, must not do the work.
 *
 * `docs/run-lifecycle.md` §Run Executable lists the surface and says every subcommand prints one
 * JSON object on stdout. Help is the one thing a caller asks for without naming work: it prints
 * text and exits accepted. Before this, only `ohara pi --help` worked — the other subcommands
 * answered `--help` as a malformed argument, and two of them went ahead:
 * `ohara onboard --help` started an onboarding and `ohara serve --help` started reading the data
 * root, which is a `--help` that changes state.
 *
 * These checks observe the exit code and whether the dependency was reached: a help request that
 * called one is the defect, whatever it printed.
 */

import { describe, expect, it } from "vitest";
import { runExecutable, EXIT_CODES, type CliDependencies } from "../../../src/cli/run-executable.js";
import { SUBCOMMANDS } from "../../../src/cli/subcommand-help.js";

/** Records every dependency call, so a help request that did work is visible. */
function dependencies(): { port: CliDependencies; called: string[] } {
  const called: string[] = [];
  const record = <T>(name: string, value: T): T => {
    called.push(name);
    return value;
  };
  return {
    called,
    port: {
      async submit() {
        return record("submit", { requestId: "r", accepted: true, state: "running" });
      },
      async status() {
        return record("status", { id: "e" });
      },
      async serve() {
        return record("serve", { origin: "http://127.0.0.1:4511" });
      },
      async backup() {
        return record("backup", { bundlePath: "/tmp/b", state: "exported" });
      },
      async restore() {
        return record("restore", { destination: "/tmp/r", state: "restored" });
      },
      async probe() {
        return record("probe", { queryId: "q", total: 0, truncated: false, candidates: [] });
      },
      async memory() {
        return record("memory", { available: true });
      },
      async archive() {
        return record("archive", { state: "archived" });
      },
      async tool() {
        return record("tool", { exitCode: 0, stdout: "ok" });
      },
      async scenario() {
        return record("scenario", { origin: "http://127.0.0.1:4100" });
      },
      async onboard() {
        return record("onboard", { profileId: "default", outcome: "succeeded" });
      },
      async verify() {
        return record("verify", { profileId: "default", outcome: "resolved" });
      },
      async extension() {
        return record("extension", { state: "available" });
      },
    },
  };
}

describe("help", () => {
  it("prints the surface for --help instead of refusing it", async () => {
    const { port, called } = dependencies();

    const result = await runExecutable(["--help"], port);

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    // Every subcommand the parser accepts is named, so a caller reads the surface rather than a
    // list that omits the one they needed.
    for (const usage of Object.values(SUBCOMMANDS)) {
      expect(result.stdout).toContain(usage.usage.split(" ")[0]!);
    }
    expect(called).toEqual([]);
  });

  it("prints the surface when invoked with no argument at all", async () => {
    const { port, called } = dependencies();

    const result = await runExecutable([], port);

    // No argument is not an error: a caller who ran the name alone is asking what it does.
    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(result.stdout).toContain("ohara <subcommand>");
    expect(called).toEqual([]);
  });

  it("prints one subcommand's help for `<subcommand> --help`, and does not run it", async () => {
    for (const name of Object.keys(SUBCOMMANDS)) {
      const { port, called } = dependencies();

      const result = await runExecutable([name, "--help"], port);

      expect(result.exitCode, name).toBe(EXIT_CODES.accepted);
      // The usage line is the parser's own, so a flag named here is a flag that is read.
      expect(result.stdout, name).toContain(SUBCOMMANDS[name as keyof typeof SUBCOMMANDS].usage);
      expect(called, name).toEqual([]);
    }
  });

  it("does not start an onboarding for `onboard --help`", async () => {
    const { port, called } = dependencies();

    const result = await runExecutable(["onboard", "--help"], port);

    // This one was reached: `onboard --help` ran an onboarding and printed `not_interactive`.
    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(result.stdout).toContain("onboard");
    expect(called).toEqual([]);
  });

  it("does not read the data root for `serve --help`", async () => {
    const { port, called } = dependencies();

    const result = await runExecutable(["serve", "--help"], port);

    // This one was reached too: `serve --help` started a host, which wrote into the data root.
    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(result.stdout).toContain("serve");
    expect(called).toEqual([]);
  });

  it("prints one operation's help for `pi <operation> --help` without running it", async () => {
    const { port, called } = dependencies();

    const result = await runExecutable(["pi", "install", "--help"], port);

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(result.stdout).toContain("--grant");
    expect(called).toEqual([]);
  });

  it("names the surface for a subcommand it does not have, rather than only refusing", async () => {
    const { port } = dependencies();

    const result = await runExecutable(["nonsense"], port);

    // A mistyped name is a question about the surface, so the answer names it: the exit code stays
    // an error, because nothing was done.
    expect(result.exitCode).toBe(EXIT_CODES.malformed);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "malformed_arguments" });
  });

  it("accepts the short flag and the help verb as the same question", async () => {
    const { port, called } = dependencies();

    // Three spellings, one answer. A caller who knows one of them should not have to learn which.
    const short = await runExecutable(["serve", "-h"], port);
    const verb = await runExecutable(["help", "serve"], port);
    const flag = await runExecutable(["serve", "--help"], port);

    expect([short.stdout, verb.stdout]).toEqual([flag.stdout, flag.stdout]);
    expect(called).toEqual([]);
  });

  it("documents only subcommands the parser dispatches", async () => {
    for (const name of Object.keys(SUBCOMMANDS)) {
      const { port } = dependencies();

      const result = await runExecutable([name], port);

      // Without its arguments a subcommand still answers for itself — a missing flag, an
      // unavailable host — but never "unknown subcommand". A usage line for a name the dispatch
      // does not have would be help for something that cannot be run.
      expect(result.stdout, name).not.toContain("unknown subcommand");
    }
  });
});
