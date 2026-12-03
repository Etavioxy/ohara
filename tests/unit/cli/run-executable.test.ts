import { describe, expect, it } from "vitest";
import { runExecutable, type CliDependencies } from "../../../src/cli/run-executable.js";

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
      return {};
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

describe("runExecutable", () => {
  it("prints a single JSON object for an accepted control", async () => {
    const result = await runExecutable(["start", "--about-me", "a", "--whither", "w"], dependencies());

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ requestId: "request-1", accepted: true, state: "running" });
  });

  it("exits 2 for malformed arguments", async () => {
    const result = await runExecutable(["start"], dependencies());

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).code).toBe("malformed_arguments");
  });

  it("exits 3 when the host is unavailable", async () => {
    const result = await runExecutable(
      ["status", "execution-1"],
      dependencies({
        async status() {
          throw Object.assign(new Error("no host"), { code: "host_unavailable" });
        },
      }),
    );

    expect(result.exitCode).toBe(3);
  });

  it("exits 4 for a revision conflict", async () => {
    const result = await runExecutable(
      ["stop", "execution-1", "--expected-revision", "2"],
      dependencies({
        async submit() {
          throw Object.assign(new Error("conflict"), { code: "revision_conflict" });
        },
      }),
    );

    expect(result.exitCode).toBe(4);
  });

  it("exits 5 for a rejected action and still prints the JSON body", async () => {
    const result = await runExecutable(
      ["wake", "execution-1", "--prompt", "again"],
      dependencies({
        async submit() {
          return { requestId: "request-2", accepted: false, state: "completed", reason: "terminal_execution" };
        },
      }),
    );

    expect(result.exitCode).toBe(5);
    expect(JSON.parse(result.stdout)).toMatchObject({ accepted: false, reason: "terminal_execution" });
  });

  it("exits 5, not 3, when the host refuses to start on its configuration", async () => {
    // `docs/views/app-configuration.md` §Configuration file calls a model name the catalog does not
    // serve "an explicit startup failure". Reporting it as an unavailable host would print exit 3,
    // whose meaning is "retry": the file is there and readable, and a retry reads the same bytes.
    const result = await runExecutable(
      ["serve"],
      dependencies({
        async serve() {
          throw Object.assign(
            new Error("/tmp/root/config.toml: the model catalog does not serve claude-nonesuch-9 on anthropic"),
            { code: "configuration_invalid" },
          );
        },
      }),
    );

    expect(result.exitCode).toBe(5);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "configuration_invalid" });
  });

  it("still reports an unreachable host as exit 3, so the two are not one status", async () => {
    // The pair, because either alone is satisfied by a classifier that answers one constant. An
    // unavailable host is the case 3 exists for: the bytes are not there to re-read.
    const result = await runExecutable(
      ["serve"],
      dependencies({
        async serve() {
          throw Object.assign(new Error("the host is not running"), { code: "host_unavailable" });
        },
      }),
    );

    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "host_unavailable" });
  });

  it("reports a malformed argument as exit 2, not as a rejected action", async () => {
    // `docs/run-lifecycle.md` §Run Executable gives 2 to malformed arguments and 5 to a rejected action;
    // a classifier that sent every code to 5 would pass the configuration case and fail here.
    const result = await runExecutable(["tool"], dependencies({}));

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "malformed_arguments" });
  });

  it("reports the revision it used when --expected-revision is omitted", async () => {
    const result = await runExecutable(
      ["stop", "execution-1"],
      dependencies({
        async submit(request) {
          return { requestId: request.requestId, accepted: true, state: "stopping", revision: 7 };
        },
      }),
    );

    expect(JSON.parse(result.stdout).revision).toBe(7);
  });

  it("maps every documented subcommand", async () => {
    for (const argv of [
      ["start", "--about-me", "a", "--whither", "w"],
      ["wake", "e", "--prompt", "p"],
      ["stop", "e"],
      ["resume", "e", "--checkpoint", "c"],
      ["fork", "e", "--checkpoint", "c", "--question", "q"],
      ["status", "e"],
      ["serve"],
      ["tool", "finance/tax/e-tax", "submit"],
    ]) {
      const result = await runExecutable(argv, dependencies());
      expect(result.exitCode).toBe(0);
    }
  });

  it("rejects an unknown subcommand as malformed", async () => {
    const result = await runExecutable(["nonsense"], dependencies());

    expect(result.exitCode).toBe(2);
  });
});
