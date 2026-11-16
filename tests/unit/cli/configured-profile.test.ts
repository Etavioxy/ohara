import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuredProfile } from "../../../src/cli/configured-profile.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-configured-profile-"));
  roots.push(dir);
  return dir;
}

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
    await writeFile(
      join(dataRoot, "config.toml"),
      [
        "[profiles.default]",
        'provider = "anthropic"',
        'model = "claude-sonnet-4"',
        'credential_ref = "ohara://credential/anthropic"',
        "",
      ].join("\n"),
      "utf8",
    );

    expect(configuredProfile(dataRoot, "default")).toEqual({
      id: "default",
      revision: "1",
      provider: "anthropic",
      model: "claude-sonnet-4",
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
    await writeFile(join(dataRoot, "config.toml"), '[profiles.default]\nprovider = "anthropic"\n', "utf8");

    expect(configuredProfile(dataRoot, "default")).toBeUndefined();
  });

  it("returns undefined for an id the document does not name", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), '[profiles.default]\nprovider = "a"\nmodel = "b"\ncredential_ref = "c"\n', "utf8");

    // A second profile is a different entry, not a fallback to the first: returning one
    // would run an execution on a model the caller did not name.
    expect(configuredProfile(dataRoot, "other")).toBeUndefined();
  });
});
