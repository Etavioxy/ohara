import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";
import { configuredTrustedClientOrigins } from "../../../src/cli/host-settings.js";
import { parseToml } from "../../../src/host/toml.js";
import { modelResolutionOf, providerRegistrationOf } from "../../../src/pi/provider-configuration.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-configuration-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/views/app-configuration.md` §Configuration file: "The host writes it on
 * first run, when the data root has no configuration file. The defaults are
 * compiled into the host rather than read from a template shipped beside it… An
 * existing file is never overwritten, and a file that fails to parse is reported
 * rather than replaced with defaults."
 *
 * "Never overwritten" is the rule with a cost when it is wrong: a user who has
 * edited the file loses their edits to a host that decided the file looked stale.
 */
describe("the first-run configuration file", () => {
  it("writes the compiled defaults when the data root has none", async () => {
    const dataRoot = await root();

    const written = seedConfiguration(dataRoot);

    expect(written).toBe(true);
    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    // The sections the contract lists, each with at least one key: a file that
    // parsed to an empty document would leave the panel with nothing to edit.
    expect(text).toContain("[profiles.default]");
    expect(text).toContain("[limits]");
    expect(text).toContain("[connection]");
    expect(text).toContain("[appearance]");
    expect(text).toContain("[shortcuts]");
  });

  it("holds a credential reference and never a credential", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    // `docs/onboarding.md` §What it writes: "The configuration file holds the
    // credential reference, never the value."
    expect(text).toMatch(/credential_ref\s*=\s*"ohara:\/\/credential\//);
    expect(text).not.toMatch(/api[_-]?key/i);
    expect(text).not.toMatch(/sk-/);
  });

  it("leaves an existing file alone, whatever it contains", async () => {
    const dataRoot = await root();
    const path = join(dataRoot, CONFIGURATION_FILENAME);
    // Hand-written, with a comment the compiled defaults would not produce: the
    // file a user edited is theirs, and a host that rewrote it would discard work
    // it cannot reconstruct.
    await writeFile(path, '# my own notes\n[connection]\nport = 9999\n', "utf8");

    const written = seedConfiguration(dataRoot);

    expect(written).toBe(false);
    expect(await readFile(path, "utf8")).toBe('# my own notes\n[connection]\nport = 9999\n');
  });

  it("is readable only by its owner", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const mode = (await stat(join(dataRoot, CONFIGURATION_FILENAME))).mode & 0o777;
    // The file names providers and paths, so it is not world-readable even though
    // it holds no credential.
    expect(mode.toString(8)).toBe("600");
  });

  it("names a file the rest of the host can find without repeating the name", async () => {
    // One home for the path: a second literal would let the writer and the reader
    // disagree about which file the configuration lives in.
    expect(CONFIGURATION_FILENAME).toBe("config.toml");
  });

  it("writes a document that parses, so first run never leaves a file the host refuses", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    // The defaults are a document the host itself reads. A default that failed to
    // parse would make every first run start in the state the contract calls a
    // reported error, and the panel would open on an unreadable file.
    expect(parseToml(text).errors).toEqual([]);
  });

  it("seeds a model the catalog serves, so a fresh data root can start", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "The seeded model name is one the model
    // catalog serves, because a name the catalog does not serve is an explicit startup failure, per
    // pi-integration §Model profile resolution. The seed uses the undated name: a dated identifier
    // pins one snapshot, and a default that silently ages out of the catalog would make every fresh
    // data root fail."
    //
    // The catalog is the package's own, read here rather than restated: a literal list in this test
    // would agree with a seed nobody can launch and pass anyway.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const parsed = parseToml(await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8"));
    // Read through the parser the host reads the file with, not a regex over the text: the seed is a
    // document, and what the host sees is the parsed value.
    const profile = parsed.value["profiles"] as { default?: { provider?: string; model?: string } } | undefined;
    const provider = profile?.default?.provider;
    const model = profile?.default?.model;
    expect(model, "the seeded document names no model").toBeDefined();
    expect(provider, "the seeded document names no provider").toBeDefined();

    // Asked the way startup asks, not with a list comparison of its own. The startup refusal resolves
    // the name through `modelResolutionOf`, which registers the provider and calls `getModel`; a check
    // that compared catalog ids instead could pass while startup refused, which is exactly the drift
    // this pin exists to prevent.
    const resolution = providerRegistrationOf(String(provider), {});
    expect(resolution.ok, `the catalog serves no provider named ${String(provider)}`).toBe(true);
    expect(await modelResolutionOf(resolution, String(model)), `the seeded model ${String(model)} does not resolve`)
      .toBe("resolved");
    // The undated form, which is how the name survives a catalog regeneration. A dated identifier ends
    // in `YYYYMMDD`; the undated one is a prefix of it, so a "starts with" check would call the seed
    // dated merely because a dated snapshot exists beside it.
    expect(String(model), "the seed is a dated identifier, which pins one snapshot").not.toMatch(/-\d{8}$/);
  });
  it("enrols the desktop shell's fixed origin", async () => {
    // `docs/desktop-app.md` §Credentials on ordinary requests: "The desktop build serves packaged assets from
    // a fixed application origin, so that origin is enrolled in the host's `trustedClientOrigins`... Without
    // enrollment the host refuses ordinary requests and observation upgrades." A fresh data root is exactly
    // where a user first opens the packaged application, so a seed that omitted the origin would make the
    // first launch show a workspace that is present but unusable — every request answered 403.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(text).toMatch(/trusted_client_origins\s*=\s*\[\s*"app:\/\/ohara"\s*\]/);
    // The value has to be one the host accepts, not merely present: the same shape check runs at startup.
    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["app://ohara"]);
  });

  it("enrols no other origin", async () => {
    // An enrolled origin is trusted for ordinary requests by any process that can claim it. `app://ohara`
    // is a scheme only the shell registers; a second entry would be a second claim this file makes on the
    // user's behalf.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["app://ohara"]);
  });
});
