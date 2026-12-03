import { describe, expect, it } from "vitest";
import { runExecutable, EXIT_CODES, type CliDependencies } from "../../../src/cli/run-executable.js";

function dependencies(): CliDependencies {
  return {
    submit: async () => ({}), status: async () => ({}), serve: async () => ({}),
    backup: async () => ({}), restore: async () => ({}), probe: async () => ({}), memory: async () => ({}),
    archive: async () => ({}), tool: async () => ({ exitCode: 0, stdout: "{}" }),
    scenario: async () => ({}), onboard: async () => ({}), extension: async () => ({}),
    verify: async () => ({}),
  };
}

/**
 * `docs/pi-extensions.md` §Help text: "`ohara pi --help` lists the seven operations
 * above with their arguments and the grant requirement, and each subcommand's help
 * names the fields it writes. Help is generated from the same declarations the parser
 * validates against, so a documented argument and an accepted argument cannot drift
 * apart."
 */
describe("ohara pi help", () => {
  it("lists all seven operations and which need a grant", async () => {
    const result = await runExecutable(["pi", "--help"], dependencies());

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    for (const operation of ["list", "add", "install", "update", "remove", "commands", "hook"]) {
      expect(result.stdout).toContain(operation);
    }
    // The grant requirement is a column of the contract's table, so it is in the help.
    expect(result.stdout).toMatch(/install .*requires a grant/);
  });

  it("answers help for a subcommand without running it", async () => {
    let called = false;
    const result = await runExecutable(["pi", "install", "--help"], {
      ...dependencies(),
      extension: async () => { called = true; return {}; },
    });

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(result.stdout).toContain("<extension-id> --grant <grant-id>");
    // Help is not an operation: a `--help` that ran the install would be the worst
    // possible reading of the flag.
    expect(called).toBe(false);
  });

  it("keeps help out of the accepted-flag set, so a documented flag is a real one", async () => {
    const result = await runExecutable(["pi", "add", "x", "--source", "y", "--nonsense"], dependencies());
    expect(result.exitCode).toBe(EXIT_CODES.malformed);
  });
});
