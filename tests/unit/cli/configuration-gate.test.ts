import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startupConfigurationFailure } from "../../../src/cli/configuration-gate.js";

/**
 * What the host refuses to start on.
 *
 * `docs/views/app-configuration.md` §Configuration file gives two startup failures: "A ﬁle that fails
 * to parse is reported rather than replaced with defaults", and a model name the catalog does not
 * serve "is an explicit startup failure", per `docs/pi-integration.md` §Model profile resolution,
 * which adds that "nothing exempts a default". Both are `configuration_invalid` and both name the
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

    expect(gate(dataRoot)).toBeUndefined();
  });

  it("reports a parse error with the file, line and column", async () => {
    const dataRoot = await root();
    await document(dataRoot, ["[connection]", 'port = "4511']);

    const failure = gate(dataRoot);

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toMatch(/config\.toml:2:\d+: /);
  });

  it("reports a model the catalog does not serve, naming the file too", async () => {
    // The reader's next act is to open the file, so the message carries its path; without it the same
    // two names appear in a Run's failure with nothing saying where they live.
    const dataRoot = await root();
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "anthropic"',
      'model = "claude-sonnet-4"',
      'credential_ref = "ohara://credential/anthropic"',
    ]);

    const failure = gate(dataRoot);

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("config.toml");
    expect(failure?.message).toContain("the model catalog does not serve claude-sonnet-4 on anthropic");
  });

  it("refuses a section that names a provider and a model but no credential reference", async () => {
    // `configuredProfile` treats that section as no profile, which would let the host start and fail at
    // the reference on the first Run — the outcome the gate exists to prevent.
    const dataRoot = await root();
    await document(dataRoot, ["[profiles.default]", 'provider = "anthropic"', 'model = "claude-sonnet-4-5"']);

    const failure = gate(dataRoot);

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("no credential_ref");
  });

  it("judges a declared provider by its own model list, not the catalog's", async () => {
    // A declared `models` list replaces the catalog's for that provider, so a name the catalog does not
    // serve can still launch. Judging by the catalog alone would refuse a launch the host would accept.
    const dataRoot = await root();
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "anthropic"',
      'model = "house-1"',
      'credential_ref = "ohara://credential/anthropic"',
    ]);
    const declared = {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [{ id: "house-1", name: "house-1", input: ["text"], cost: { input: 0, output: 0 } }],
    };

    // Without the declaration the catalog decides, and it does not serve that name.
    expect(gate(dataRoot)?.message).toContain("does not serve house-1");
    // With it, the launch would have worked, so startup lets it through.
    expect(gate(dataRoot, { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) })).toBeUndefined();
  });

  it("judges the profile in the document it parsed, not a second read", async () => {
    // One read, one judgement: a host that re-read the file to judge the profile could start or refuse
    // on a document different from the one it validated, which is the seam a concurrent edit lands in.
    // The observable consequence is that a document whose profile is absent passes — the parse result
    // that had no error is the same one the profile was read from.
    const dataRoot = await root();
    await document(dataRoot, ["[profiles.other]", 'provider = "anthropic"', 'model = "claude-sonnet-4"']);

    expect(gate(dataRoot)).toBeUndefined();
  });
});

/** The gate as the host calls it, with no declarations in the environment. */
function gate(dataRoot: string, environment: Record<string, string | undefined> = {}) {
  return startupConfigurationFailure(dataRoot, environment);
}
