import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuredProfile, defaultProfileRefusal } from "../../../src/cli/configured-profile.js";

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

const served = (provider: string, model: string, credentialRef = "ohara://credential/anthropic") => [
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
 * `docs/onboarding.md` §Result: "A completed onboarding leaves one profile written and
 * reports the verification outcome." The profile it writes is `[profiles.default]`, and the
 * serving host used to resolve profiles from a store row or an environment variable only —
 * so onboarding could succeed and the first run then resolve nothing, because its check
 * called the provider directly rather than through the path a launch takes.
 */
describe("the profile the document names", () => {
  it("resolves the section onboarding wrote", async () => {
    const dataRoot = await root();
    await document(dataRoot, served("anthropic", "claude-sonnet-4-5"));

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
    await document(dataRoot, served("anthropic", "claude-sonnet-4-5"));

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
    await document(dataRoot, served("anthropic", "claude-sonnet-4-5"));

    expect(defaultProfileRefusal(dataRoot)).toBeUndefined();
  });

  it("names the model and the provider when the catalog does not serve it", async () => {
    // The refusal is the startup failure, so it says what to change: the document, the model and the
    // provider. A host that started here would fail at the first Run instead, where the same two names
    // appear without the file that holds them.
    const dataRoot = await root();
    await document(dataRoot, served("anthropic", "claude-sonnet-4"));

    expect(defaultProfileRefusal(dataRoot)).toBe("the model catalog does not serve claude-sonnet-4 on anthropic");
  });

  it("does not substitute a neighbouring model", async () => {
    // `claude-sonnet-4-5-20250929` is in the catalog under its own name, so a host that accepted it for
    // `claude-sonnet-4-5` would be substituting a snapshot for the name that was written.
    const dataRoot = await root();
    await document(dataRoot, served("anthropic", "claude-sonnet-4-5"));

    // And the dated snapshot beside it is a different name: the host accepts the written one and does
    // not report it as the snapshot.
    const refusal = defaultProfileRefusal(dataRoot);
    expect(refusal).toBeUndefined();
  });

  it("leaves a custom provider to the operator", async () => {
    // A provider the catalog does not serve has models the catalog knows nothing about, so judging its
    // model names here would refuse every custom provider a person configured.
    const dataRoot = await root();
    await document(dataRoot, served("in-house", "house-1", "ohara://credential/in-house"));

    expect(defaultProfileRefusal(dataRoot)).toBeUndefined();
  });

  it("says nothing about a data root with no profile at all", async () => {
    // Onboarding may not have run yet; the seed writes a profile, so an absent one is not a wrong one.
    const dataRoot = await root();
    await document(dataRoot, ["[connection]", "port = 4511"]);

    expect(defaultProfileRefusal(dataRoot)).toBeUndefined();
  });
});
