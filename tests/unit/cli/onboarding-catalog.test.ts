import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OnboardingService, type OnboardingAnswers } from "../../../src/cli/onboarding.js";
import { CredentialStore } from "../../../src/storage/credentials.js";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-onboarding-catalog-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const answers: OnboardingAnswers = {
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  credential: "sk-test-value",
};

function service(dataRoot: string, verify: () => Promise<void> = async () => undefined): OnboardingService {
  return new OnboardingService({ dataRoot, environment: {}, verify });
}

/**
 * A name the catalog does not serve must not reach the configuration file.
 *
 * `docs/onboarding.md` §Flow §Ones the catalog does not serve: "A written profile the host cannot
 * resolve is an explicit launch failure, so accepting an unknown name would finish setup and then
 * fail the first real run, where nothing points back to setup as the cause."
 *
 * This is the defect these checks exist for: before them, an onboarding run accepted any string as a
 * model name and wrote it into the profile, and the host then refused to start — measured with
 * `claude-sonnet-4`, a name the seed configuration itself once used. The check reads the file, not
 * the report, because the file is what makes the host fail.
 */
describe("a name the catalog does not serve", () => {
  it("refuses a model the provider does not serve, and writes no profile", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).complete({ ...answers, model: "claude-sonnet-4" });

    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("model_not_served");
    // The nearest served name is what the reader needs, not just the refusal.
    expect(result.error?.message).toContain("claude-sonnet-4-5");
    // The document is left as it was: the run refused rather than writing a profile with a name the host
    // will not launch. It writes nothing at all, because `docs/views/app-configuration.md` §Configuration
    // file makes the seed declare no profile — there is no earlier section to leave in place.
    const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(configuration).not.toContain("profiles.");
    expect(configuration).not.toContain('model = "claude-sonnet-4"');
  });

  it("offers the model step again rather than the retry command", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).complete({ ...answers, model: "claude-sonnet-4" });

    // §Verification §Failure and recovery: "The model name is one no provider serves | The model step
    // again; `--verify-only` cannot fix a name that does not resolve". A retry reuses the written
    // profile, so sending the reader there for a name fault would loop them forever.
    expect(result.nextCommand).not.toContain("--verify-only");
    expect(result.nextCommand).toContain("ohara onboard");
  });

  it("refuses a provider the catalog does not carry, before storing a credential", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).complete({ ...answers, provider: "in-house" });

    expect(result.outcome).toBe("failed");
    expect(result.error?.code).toBe("provider_not_catalogued");
    // The credential step runs before the model step and after the provider step, so a provider
    // refused at its own step must not have left a secret on disk under a reference nothing serves.
    expect(new CredentialStore(dataRoot).resolve("ohara://credential/in-house", {})).toBeUndefined();
  });

  it("names the provider a typo was reaching for", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).complete({ ...answers, provider: "anthropc" });

    expect(result.error?.code).toBe("provider_not_catalogued");
    expect(result.error?.message).toContain("anthropic");
  });

  it("accepts a name the catalog serves", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    // The other half of the rule: the check refuses what does not resolve and admits what does, so
    // it is not "onboarding refuses every name".
    const result = await service(dataRoot).complete(answers);

    expect(result.outcome).toBe("succeeded");
    const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(configuration).toContain('model = "claude-sonnet-4-5"');
  });

  it("admits a provider declared through the environment, which the catalog does not carry", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    // `docs/pi-integration.md` §Model profile resolution: "A custom provider needs a provider
    // configuration on the host side." So the provider check asks whether a launch could register
    // this provider, not whether Pi's own catalog lists it — a host-side declaration is the whole
    // point of the escape hatch.
    const run = new OnboardingService({
      dataRoot,
      environment: {
        OHARA_PROVIDER_IN_HOUSE: JSON.stringify({
          baseUrl: "https://in-house.test/v1",
          api: "openai-completions",
          models: [{ id: "house-1", api: "openai-completions" }],
        }),
      },
      verify: async () => undefined,
    });

    const result = await run.complete({ ...answers, provider: "in-house", model: "house-1" });

    expect(result.outcome).toBe("succeeded");
    expect(result.error).toBeUndefined();
  });
});
