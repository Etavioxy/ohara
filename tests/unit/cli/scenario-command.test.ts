import { describe, expect, it } from "vitest";
import { runExecutable, EXIT_CODES, type CliDependencies } from "../../../src/cli/run-executable.js";

function dependencies(overrides: Partial<CliDependencies> = {}): CliDependencies {
  return {
    submit: async () => ({}),
    status: async () => ({}),
    serve: async () => ({}),
    backup: async () => ({}),
    restore: async () => ({}),
    probe: async () => ({}),
    memory: async () => ({}),
    archive: async () => ({}),
    tool: async () => ({ exitCode: 0, stdout: "{}" }),
    scenario: async () => ({}),
    onboard: async () => ({}),
    verify: async () => ({}),
    extension: async () => ({}),
    ...overrides,
  };
}

describe("scenario subcommand", () => {
  it("prints the isolated host's enrollment URL and origin as one JSON object", async () => {
    const result = await runExecutable(["scenario", "--pack", "recursive-work", "--seed", "fixed"], dependencies({
      scenario: async (options) => ({
        origin: "http://127.0.0.1:4100",
        workspaceUrl: `http://127.0.0.1:4100/#pair=${"x".repeat(8)}`,
        packId: options.packId,
        seed: options.seed,
      }),
    }));

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(JSON.parse(result.stdout)).toMatchObject({
      origin: "http://127.0.0.1:4100", packId: "recursive-work", seed: "fixed",
    });
  });

  it("requires a pack and a seed instead of choosing a hidden default", async () => {
    for (const argv of [["scenario"], ["scenario", "--pack", "recursive-work"], ["scenario", "--seed", "fixed"]]) {
      const result = await runExecutable(argv, dependencies());
      expect(result.exitCode).toBe(EXIT_CODES.malformed);
      expect(JSON.parse(result.stdout)).toMatchObject({ code: "malformed_arguments" });
    }
  });

  it("reports an unknown pack as a rejected action rather than starting a host", async () => {
    const result = await runExecutable(["scenario", "--pack", "absent", "--seed", "fixed"], dependencies({
      scenario: async () => {
        throw Object.assign(new Error("scenario_unknown_pack"), { code: "scenario_unknown_pack" });
      },
    }));

    expect(result.exitCode).toBe(EXIT_CODES.rejected);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "scenario_unknown_pack" });
  });
});
