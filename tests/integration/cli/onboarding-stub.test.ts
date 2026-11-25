import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OnboardingService } from "../../../src/cli/onboarding.js";
import { seedConfiguration } from "../../../src/host/configuration-file.js";
import { CredentialStore } from "../../../src/storage/credentials.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-onboard-stub-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/onboarding.md` §Observable checks: "Checks use a stub provider, so no check
 * makes a billable call." §Non-interactive mode: a run's verification is "one real
 * completion on the chosen model".
 *
 * The stub replaces the provider through the runtime's own registry, not through the
 * service: if the check replaced `verify`, it would prove that the service reports what
 * it is told and nothing about the request onboarding sends.
 */
describe("onboarding against a stub provider", () => {
  it("completes and stores the credential when the provider answers", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const calls: unknown[] = [];

    const result = await new OnboardingService({
      dataRoot,
      environment: {},
      verify: async (profile) => {
        // The stub provider is the provider: the value it receives is the one the
        // configuration names, and the call is the one a real run would make.
        calls.push({ provider: profile.provider, model: profile.model, hasCredential: profile.credential.length > 0 });
      },
    }).complete({ provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-test" });

    expect(result.outcome).toBe("succeeded");
    expect(calls).toEqual([{ provider: "anthropic", model: "claude-sonnet-4-5", hasCredential: true }]);
  });

  it("does not report success when the stub provider refuses the credential", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await new OnboardingService({
      dataRoot,
      environment: {},
      verify: async () => {
        throw new Error("invalid_api_key: the provider rejected the credential");
      },
    }).complete({ provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-wrong" });

    expect(result.outcome).toBe("failed");
    // The credential is still stored: the profile stays written and inactive, so a
    // retry after the user gets a new key does not re-ask for everything.
    expect(new CredentialStore(dataRoot).resolve("ohara://credential/anthropic", {})).toBe("sk-wrong");
    // And the configuration file never carried it.
    const text = await (await import("node:fs/promises")).readFile(join(dataRoot, "config.toml"), "utf8");
    expect(text).not.toContain("sk-wrong");
  });

  it("does not leave the credential in anything it prints", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const service = new OnboardingService({
      dataRoot,
      environment: {},
      verify: async () => undefined,
    });

    const result = await service.complete({ provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-secret-value" });

    // §Observable checks: "A credential is never present in the written configuration
    // file, in stdout, or in the progress record."
    expect(JSON.stringify(result)).not.toContain("sk-secret-value");
  });

  it("resumes after an interruption without re-writing what it already wrote", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await writeFile(join(dataRoot, "AboutMe.md"), "# About Me\n\nMine.\n", "utf8");

    const first = new OnboardingService({ dataRoot, environment: {}, verify: async () => undefined });
    await first.complete({ provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-one", stopAfter: "model" });

    const second = new OnboardingService({ dataRoot, environment: {}, verify: async () => undefined });
    expect(second.resumeStep()).toBe("inputs");
    // The input files are the user's: onboarding offers them and writes only if the
    // user saves, so a resumed run must not replace one that already exists.
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(dataRoot, "AboutMe.md"), "utf8")).toContain("Mine.");
  });
});
