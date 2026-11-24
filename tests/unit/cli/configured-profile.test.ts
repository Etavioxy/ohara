import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuredProfile, profileRefusalOf } from "../../../src/cli/configured-profile.js";
import { parseToml } from "../../../src/host/toml.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-configured-profile-"));
  roots.push(dir);
  return dir;
}

/** Writes the configuration file a case needs, in the document's own shape. */
async function document(dataRoot: string, lines: readonly string[]): Promise<void> {
  await writeFile(join(dataRoot, "config.toml"), `${lines.join("\n")}\n`, "utf8");
}

const profileDocument = (provider: string, model: string, credentialRef: string) => [
  "[profiles.default]",
  `provider = "${provider}"`,
  `model = "${model}"`,
  `credential_ref = "${credentialRef}"`,
];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation that
 * could disagree with the file."
 *
 * `docs/onboarding.md` §Observable checks: "A completed onboarding leaves one profile written and
 * reports the verification outcome." The profile it writes is `[profiles.default]`, and the
 * serving host used to resolve profiles from a store row or an environment variable only —
 * so onboarding could succeed and the first run then resolve nothing, because its check
 * called the provider directly rather than through the path a launch takes.
 */
describe("the profile the document names", () => {
  it("resolves the section onboarding wrote", async () => {
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4-5", "ohara://credential/anthropic"));

    expect(configuredProfile(dataRoot, "default")).toEqual({
      id: "default",
      revision: "1",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      settings: {},
      credentialRef: "ohara://credential/anthropic",
      // The document carries no capability list yet, and every session this host opens
      // uses tools, so that is what a configurable profile has.
      capabilities: ["tool_use"],
    });
  });

  it("returns undefined for a section that is not a profile", async () => {
    const dataRoot = await root();
    // A provider without a model cannot produce a launch, and resolving it would fail
    // inside the session instead of at the reference.
    await document(dataRoot, ['[profiles.default]', 'provider = "anthropic"']);

    expect(configuredProfile(dataRoot, "default")).toBeUndefined();
  });

  it("returns undefined for an id the document does not name", async () => {
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4-5", "ohara://credential/anthropic"));

    // A second profile is a different entry, not a fallback to the first: returning one
    // would run an execution on a model the caller did not name.
    expect(configuredProfile(dataRoot, "other")).toBeUndefined();
  });
});

/**
 * The default profile against the catalog, at startup.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A model name written into configuration must
 * resolve to an entry in the catalog. A name the catalog does not offer is an explicit launch failure
 * rather than a fallback to a neighbouring model… Nothing exempts a default: the seeded name in
 * app-configuration §Configuration file resolves the same way, and failing there is reported as the
 * startup failure it is rather than silently repaired."
 */
describe("the default profile against the catalog", () => {
  it("accepts the profile the seed writes", async () => {
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4-5", "ohara://credential/anthropic"));

    expect(await refusalOf(dataRoot)).toBeUndefined();
  });

  it("names the model and the provider when the catalog does not serve it", async () => {
    // The refusal is the startup failure, so it says what to change: the document, the model and the
    // provider. A host that started here would fail at the first Run instead, where the same two names
    // appear without the file that holds them.
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4", "ohara://credential/anthropic"));

    expect(await refusalOf(dataRoot)).toBe("the model catalog does not serve claude-sonnet-4 on anthropic");
  });

  it("accepts a dated snapshot under its own name", async () => {
    // The catalog lists `claude-sonnet-4-5` and `claude-sonnet-4-5-20250929` as two names. Both are
    // served, so both start — the host neither substitutes one for the other nor reports a served name
    // as the other's absence. A prefix match would accept a name the catalog does not carry, which the
    // case above covers.
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4-5-20250929", "ohara://credential/anthropic"));

    expect(await refusalOf(dataRoot)).toBeUndefined();
  });

  it("accepts a custom provider the host was told about", async () => {
    // A provider the catalog does not serve has models the catalog knows nothing about, so the answer
    // comes from the declaration — the same resolution the launch uses, which is why the two cannot
    // disagree about whether a launch would have worked.
    const dataRoot = await root();
    await document(dataRoot, profileDocument("in-house", "house-1", "ohara://credential/in-house"));
    const declared = {
      baseUrl: "http://127.0.0.1:1/v1",
      api: "openai-completions",
      models: [{ id: "house-1", name: "house-1", input: ["text"], cost: { input: 0, output: 0 } }],
    };

    expect(await refusalOf(dataRoot, { OHARA_PROVIDER_IN_HOUSE: JSON.stringify(declared) })).toBeUndefined();
  });

  it("says nothing about a custom provider the host was not told about", async () => {
    // `docs/pi-integration.md` §Model profile resolution: "A custom provider needs a provider
    // configuration on the host side" — a fact about the provider, not about the model name. The launch
    // reports it as `provider_not_configured: in-house is not configured on this host`, naming the
    // provider; the gate's sentence would name the model and never the missing declaration.
    const dataRoot = await root();
    await document(dataRoot, profileDocument("in-house", "house-1", "ohara://credential/in-house"));

    expect(await refusalOf(dataRoot)).toBeUndefined();
  });

  it("says nothing about a declaration that is present and does not read", async () => {
    // `docs/pi-integration.md` §Model profile resolution has such a declaration "reported rather than
    // replaced by the catalog's entry", and the launch reports it, naming the variable. The gate's own
    // failure names the configuration file, which is not what does not read, so this is not its answer.
    const dataRoot = await root();
    await document(dataRoot, profileDocument("anthropic", "claude-sonnet-4-5", "ohara://credential/anthropic"));

    expect(await refusalOf(dataRoot, { OHARA_PROVIDER_ANTHROPIC: "not json" })).toBeUndefined();
  });

  it("says nothing about a section that is missing any one of the three values", async () => {
    // `configuredProfile` requires provider, model and credential reference together; a section missing
    // one is not a profile, and `docs/pi-integration.md` §Model profile resolution puts an unresolvable
    // reference in the launch lane. The rule has to hold for each of the three, or a section the launch
    // would not resolve could still be refused at startup as though it were one.
    for (const lines of [
      ['[profiles.default]', 'provider = "anthropic"', 'model = "claude-sonnet-4-5"'],
      ['[profiles.default]', 'provider = "anthropic"', 'credential_ref = "ohara://credential/anthropic"'],
      ['[profiles.default]', 'model = "claude-sonnet-4-5"', 'credential_ref = "ohara://credential/anthropic"'],
    ]) {
      const dataRoot = await root();
      await document(dataRoot, lines);
      expect(await refusalOf(dataRoot), `refused a section that is not a profile: ${lines.join(" ")}`).toBeUndefined();
    }
  });

  it("says nothing about a data root with no profile at all", async () => {
    // Onboarding may not have run yet; the seed writes a profile, so an absent one is not a wrong one.
    const dataRoot = await root();
    await document(dataRoot, ["[connection]", "port = 4511"]);

    expect(await refusalOf(dataRoot)).toBeUndefined();
  });
});

/** Parses `dataRoot`'s document and asks the question the host asks at startup. */
async function refusalOf(
  dataRoot: string,
  environment: Record<string, string | undefined> = {},
): Promise<string | undefined> {
  return profileRefusalOf(parseToml(readFileSync(join(dataRoot, "config.toml"), "utf8")).value, environment);
}
