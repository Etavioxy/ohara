import { describe, expect, it } from "vitest";
import { runExecutable, EXIT_CODES, type CliDependencies } from "../../../src/cli/run-executable.js";

function dependencies(overrides: Partial<CliDependencies> = {}): CliDependencies {
  return {
    async submit() {
      return { requestId: "request-1", accepted: true, state: "running" };
    },
    async status() {
      return { id: "execution-1", state: "running", revision: 1 };
    },
    async serve() {
      return { origin: "http://127.0.0.1:4511" };
    },
    async backup() {
      return { bundlePath: "/tmp/backup", state: "exported" };
    },
    async restore() {
      return { destination: "/tmp/restored", state: "restored" };
    },
    async probe() {
      return { queryId: "query-1", total: 0, truncated: false, candidates: [] };
    },
    async memory() {
      return { available: true, documentId: "doc-1", markdown: "# One" };
    },
    async archive() {
      return { reference: "ohara://report/r?revision=1", state: "archived" };
    },
    async tool() {
      return { exitCode: 0, stdout: "ok" };
    },
    async scenario() {
      return { origin: "http://127.0.0.1:4100", workspaceUrl: "http://127.0.0.1:4100/#pair=x" };
    },
    async verify() {
      return { profileId: "default", model: "m", outcome: "resolved", latencyMs: 0 };
    },
    async onboard() {
      return { profileId: "default", outcome: "succeeded" };
    },
    async extension() {
      return { state: "available" };
    },
    ...overrides,
  };
}

/**
 * `docs/run-lifecycle.md` §Run Executable lists `ohara onboard
 * [--non-interactive --accept-risk] [--mode <mode>] [--verify-only]`, and
 * `docs/onboarding.md` §Non-interactive mode makes `--accept-risk` a requirement
 * that is "not implied by `--non-interactive`": "An agent with full system access is
 * a real capability, and a script that grants it without saying so is a script whose
 * author did not read what it does."
 */
describe("ohara onboard", () => {
  it("runs without flags, which is the interactive path", async () => {
    const result = await runExecutable(["onboard"], dependencies());

    // A bare `onboard` is the guided flow; it does not require the automation flags,
    // and requiring them would make the documented first command unusable.
    expect(result.exitCode).toBe(EXIT_CODES.accepted);
  });

  it("passes the mode through and no longer carries a check", async () => {
    const seen: unknown[] = [];
    const result = await runExecutable(
      ["onboard", "--mode", "manual"],
      dependencies({
        async onboard(options) {
          seen.push(options);
          return { profileId: "default", outcome: "succeeded" };
        },
      }),
    );

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    // `docs/run-lifecycle.md` §Run Executable: a check is `ohara verify`, not a mode of this command.
    expect(seen).toEqual([{ mode: "manual", nonInteractive: false }]);
  });

  it("refuses a mode the contract does not list, naming the ones it accepts", async () => {
    const result = await runExecutable(["onboard", "--mode", "wizard"], dependencies());

    // "A mode that is not one of these is rejected with the accepted values listed."
    expect(result.exitCode).toBe(EXIT_CODES.malformed);
    const body = JSON.parse(result.stdout) as { code: string; message: string };
    expect(body.code).toBe("malformed_arguments");
    expect(body.message).toContain("quickstart");
    expect(body.message).toContain("manual");
    expect(body.message).toContain("local");
  });

  it("accepts advanced as an alias of manual", async () => {
    const seen: unknown[] = [];
    await runExecutable(
      ["onboard", "--mode", "advanced"],
      dependencies({
        async onboard(options) {
          seen.push(options);
          return {};
        },
      }),
    );

    // "`manual` is an alias of `advanced`" — the two name one mode, so a caller using
    // either gets the same behaviour rather than a rejected value.
    expect(seen).toEqual([{ mode: "manual", nonInteractive: false }]);
  });

  it("requires --accept-risk in non-interactive mode and names the flag", async () => {
    let called = false;
    const result = await runExecutable(
      ["onboard", "--non-interactive", "--provider", "anthropic", "--model", "m", "--credential-env", "KEY"],
      dependencies({
        async onboard() {
          called = true;
          return {};
        },
      }),
    );

    expect(result.exitCode).toBe(EXIT_CODES.malformed);
    const body = JSON.parse(result.stdout) as { message: string };
    expect(body.message).toContain("--accept-risk");
    // The refusal happens before anything is written: a run that granted the
    // capability and then complained would have already done the thing.
    expect(called).toBe(false);
  });

  it("names the first missing flag rather than defaulting it", async () => {
    const result = await runExecutable(
      ["onboard", "--non-interactive", "--accept-risk"],
      dependencies(),
    );

    // "A missing required flag fails with the flag named, rather than falling back to
    // a default the caller did not choose."
    expect(result.exitCode).toBe(EXIT_CODES.malformed);
    const body = JSON.parse(result.stdout) as { message: string };
    expect(body.message).toMatch(/--(provider|model|credential-stdin|credential-env)/);
  });

  it("reports a failed verification as a rejected action rather than a success", async () => {
    const result = await runExecutable(
      ["onboard"],
      dependencies({
        async onboard() {
          return { profileId: "default", outcome: "failed", error: { code: "invalid_api_key", message: "bad key" } };
        },
      }),
    );

    // "Reporting success without a successful completion would mean the user
    // discovers the problem on their first real run."
    expect(result.exitCode).toBe(EXIT_CODES.rejected);
    const body = JSON.parse(result.stdout) as { outcome: string };
    expect(body.outcome).toBe("failed");
  });

  it("exits 0 when verification succeeded", async () => {
    const result = await runExecutable(
      ["onboard", "--verify-only"],
      dependencies({
        async onboard() {
          return { profileId: "default", outcome: "succeeded", latencyMs: 12 };
        },
      }),
    );

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
  });
});
