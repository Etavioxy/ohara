import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";
import { startupConfigurationFailure } from "../../../src/cli/configuration-gate.js";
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
    expect(text).toContain("[limits]");
    expect(text).toContain("[connection]");
    expect(text).toContain("[appearance]");
    expect(text).toContain("[shortcuts]");
  });

  it("declares no profile and selects none", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "Which provider and model a data root uses
    // is therefore not among the compiled defaults: it is a fact about the instance, the provider the
    // person holds an account with, and a value compiled into the host would make every fresh data root
    // claim a credential nobody has." A seed that declared one would also make `docs/onboarding.md`
    // §Why a command rather than a document wrong, since that section's premise is a user who "has no
    // host, no profile and no credential".
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(text).not.toContain("[profiles.");
    expect(text).not.toContain("selected_profile");
    // No credential reference either, for the same reason: a reference without the value it names would
    // send a fresh host looking for a credential nobody installed.
    expect(text).not.toMatch(/credential_ref/);
  });

  it("holds no credential and no reference to one", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    // `docs/onboarding.md` §What it writes: "The configuration file holds the credential reference,
    // never the value." The seed holds neither, because it declares no profile to reference one from;
    // what this pins is that the first run never writes a value, which is the half with a cost.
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

  it("starts on a document that declares no profile", async () => {
    // A fresh data root is the state §Configuration file describes as legal: "the host starts, serves
    // and edits, and the absence is not among the failures a document can be reported for." Asked
    // through the gate the host itself runs, so a seed that started failing at startup would fail here.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    expect(await startupConfigurationFailure(dataRoot, {})).toBeUndefined();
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
