import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { profileLaunchFailure, startupConfigurationFailure } from "../../../src/cli/configuration-gate.js";
import { ConfigurationFileService } from "../../../src/host/configuration-service.js";
import { modelResolutionOf, providerRegistrationOf } from "../../../src/pi/provider-configuration.js";
import { profileSectionLines } from "../../support/configuration-documents.js";

/**
 * What the host refuses to start on.
 *
 * `docs/views/app-configuration.md` §Configuration file gives two startup failures: "a file that fails
 * to parse is reported rather than replaced with defaults", and a model name the catalog does not
 * serve "is an explicit startup failure", per `docs/pi-integration.md` §Model profile resolution,
 * which adds that "Nothing exempts a default". Both are `configuration_invalid` and both name the
 * file, because the reader's next act is to open it.
 */
const roots: string[] = [];

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ohara-configuration-gate-"));
  roots.push(directory);
  return directory;
}

async function document(dataRoot: string, lines: readonly string[]): Promise<void> {
  await writeFile(join(dataRoot, "config.toml"), `${lines.join("\n")}\n`, "utf8");
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("the startup configuration gate", () => {
  it("lets the seeded document through", async () => {
    // The default a fresh data root gets has to pass this check, or no machine can start.
    const { seedConfiguration } = await import("../../../src/host/configuration-file.js");
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    expect(await gate(dataRoot)).toBeUndefined();
  });

  it("reports a parse error with the file, line and column", async () => {
    const dataRoot = await root();
    await document(dataRoot, ["[connection]", 'port = "4511']);

    const failure = await gate(dataRoot);

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toMatch(/config\.toml:2:\d+: /);
  });

  it("reports a model the catalog does not serve, naming the file too", async () => {
    // The reader's next act is to open the file, so the message carries its path; without it the same
    // two names appear in a Run's failure with nothing saying where they live.
    const dataRoot = await root();
    await document(dataRoot, profileSectionLines({ profileId: "default", model: "claude-sonnet-4" }));

    const failure = await launchGate(dataRoot, "default");

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("config.toml");
    expect(failure?.message).toContain("the model catalog does not serve claude-sonnet-4 on anthropic");
  });

  it("judges a declared provider by its own model list, not the catalog's", async () => {
    // A declared `models` list replaces the catalog's for that provider, so a name the catalog does not
    // serve can still launch. Judging by the catalog alone would refuse a launch the host would accept.
    const dataRoot = await root();
    await document(dataRoot, profileSectionLines({ profileId: "default", model: "house-1" }));
    const declared = {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [{ id: "house-1", name: "house-1", input: ["text"], cost: { input: 0, output: 0 } }],
    };

    // Without the declaration the catalog decides, and it does not serve that name.
    expect((await launchGate(dataRoot, "default"))?.message).toContain("does not serve house-1");
    // With it, the launch would have worked, so startup lets it through.
    expect(await launchGate(dataRoot, "default", { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) })).toBeUndefined();
  });

  it("asks the runtime, so a declared model it will not serve is still refused", async () => {
    // The provider is one the catalog carries and the name is one the catalog serves — so a check that
    // compared catalog ids answers "served" and lets the launch fail later. The declaration replaces that
    // provider's model list with an entry whose `type` is not chat, and `getModel` — the call the port
    // makes before opening a session — returns nothing for it. Measured: this declaration registers
    // cleanly and resolves nothing, which is what makes the two answers differ.
    const dataRoot = await root();
    await document(dataRoot, profileSectionLines({ profileId: "default", model: "claude-sonnet-4-5" }));
    const declared = {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [{ type: "image", id: "claude-sonnet-4-5", name: "claude-sonnet-4-5", api: "openai-completions" }],
    };
    // The premise, so a change in Pi's behaviour turns this red instead of silently passing.
    await expect(modelResolutionOf(
      providerRegistrationOf("anthropic", { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) }),
      "claude-sonnet-4-5",
    )).resolves.toBe("unserved");

    expect((await launchGate(dataRoot, "default", { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) }))?.message)
      .toContain("does not serve claude-sonnet-4-5");
  });

  it("leaves a declaration the runtime will not compose to the launch, not to the catalog", async () => {
    // The reader accepts this document; Pi then refuses to build a provider from it, because a chat model
    // needs an `api`. Nothing about the catalog is in question, so reporting "the catalog does not serve
    // house-1" would assert something false and send the operator to the wrong line. The provider is one
    // the catalog does not carry, which is what makes Pi compose the provider from the declaration alone.
    const dataRoot = await root();
    await document(dataRoot, profileSectionLines({ profileId: "default", provider: "in-house", model: "house-1", credentialRef: "ohara://credential/in-house" }));
    const declared = { models: [{ id: "house-1", name: "house-1" }] };
    // The premise is checked rather than assumed: the declaration has to be one the reader takes and the
    // runtime refuses, or the answer below says nothing about either. Measured — Pi refuses this one and
    // composes the same shape for a catalogued provider, which is why the provider is not `anthropic`.
    await expect(modelResolutionOf(
      providerRegistrationOf("in-house", { OHARA_PROVIDER_IN_HOUSE: JSON.stringify(declared) }),
      "house-1",
    )).resolves.toBe("unusable-declaration");

    // "Left to the launch" is only worth asserting beside the launch itself: this checks the gate's
    // silence, and `tests/integration/pi/session-construction.test.ts` checks the port does refuse it —
    // two observations, because an implementation that never refuses would satisfy either alone.
    expect(await gate(dataRoot, { OHARA_PROVIDER_IN_HOUSE: JSON.stringify(declared) })).toBeUndefined();
  });

  it("refuses a document it cannot read rather than starting on compiled defaults", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "a file that fails to parse is reported
    // rather than replaced with defaults". An unreadable file is the same failure with one more cause,
    // and a document that is a directory is the deterministic version of it: no permission trick, and no
    // dependence on whether this runner happens to be privileged.
    const dataRoot = await root();
    await mkdir(join(dataRoot, "config.toml"), { recursive: true });

    const failure = await gate(dataRoot);
    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("config.toml");
  });

  it("refuses an enrolment that cannot be an origin, naming the entry", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "A value outside its declared range is
    // rejected rather than clamped." An enrolment that is not an origin enrols nothing, so a host that
    // started on it would refuse every client and say nothing about why — the startup lane is where a
    // document-level fault is reported.
    const dataRoot = await root();
    await document(dataRoot, [
      ...profileSectionLines(),
      "",
      "[connection]",
      'trusted_client_origins = ["not-an-origin"]',
    ]);

    const failure = await gate(dataRoot);
    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("not-an-origin");
    expect(failure?.message).toContain("config.toml");
  });

  it("reports the parse error rather than the profile it could not read", async () => {
    // One document, one judgement: the gate reports the first thing wrong with it and says where, and it
    // does not go on to judge a profile in a document it could not parse. The document below both fails
    // to parse and names a model nothing serves, so a gate that judged the profile first would answer
    // with the model name and send the reader to a line that is not the broken one.
    const dataRoot = await root();
    await document(dataRoot, [
      ...profileSectionLines({ model: "claude-nonesuch-9" }),
      "port = ",
    ]);

    const failure = await gate(dataRoot);
    expect(failure?.message, "the parse error was not the answer").toMatch(/config\.toml:\d+:\d+:/);
    expect(failure?.message).not.toContain("does not serve");
  });

});

/** The gate as the host calls it, with no declarations in the environment. */
function gate(dataRoot: string, environment: Record<string, string | undefined> = {}) {
  return startupConfigurationFailure(dataRoot, environment);
}

/**
 * The profile gate as a launch asks it.
 *
 * `docs/pi-integration.md` §Which profile a launch resolves makes the name the launch's own input, so a
 * launch is what judges that profile's model. The host's own start judges the document.
 */
function launchGate(dataRoot: string, profileId: string, environment: Record<string, string | undefined> = {}) {
  const document = new ConfigurationFileService(dataRoot).read();
  return profileLaunchFailure({ value: document.value, path: document.path }, profileId, environment);
}
