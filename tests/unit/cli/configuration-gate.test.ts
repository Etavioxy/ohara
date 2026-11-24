import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startupConfigurationFailure } from "../../../src/cli/configuration-gate.js";
import { ConfigurationFileService } from "../../../src/host/configuration-service.js";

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
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "anthropic"',
      'model = "claude-sonnet-4"',
      'credential_ref = "ohara://credential/anthropic"',
    ]);

    const failure = await gate(dataRoot);

    expect(failure?.code).toBe("configuration_invalid");
    expect(failure?.message).toContain("config.toml");
    expect(failure?.message).toContain("the model catalog does not serve claude-sonnet-4 on anthropic");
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
    expect((await gate(dataRoot))?.message).toContain("does not serve house-1");
    // With it, the launch would have worked, so startup lets it through.
    expect(await gate(dataRoot, { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) })).toBeUndefined();
  });

  it("asks the runtime, so a declared model it will not serve is still refused", async () => {
    // A declared `models` entry whose `type` is not chat passes any check that compares ids, and
    // `getModel` — the call the port makes before opening a session — returns nothing for it. The gate
    // registers the same declaration with the same runtime, so the two answers cannot differ.
    const dataRoot = await root();
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "in-house"',
      'model = "house-1"',
      'credential_ref = "ohara://credential/in-house"',
    ]);
    const declared = {
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [{ type: "image", id: "house-1", name: "house-1", api: "openai-completions" }],
    };

    expect((await gate(dataRoot, { OHARA_PROVIDER_IN_HOUSE: JSON.stringify(declared) }))?.message)
      .toContain("does not serve house-1");
  });

  it("leaves a declaration the runtime will not compose to the launch, not to the catalog", async () => {
    // The reader accepts this document and the seeded model name is one the catalog serves, so the
    // catalog is not in question: Pi refuses to compose the declaration itself. Reporting "the catalog
    // does not serve claude-sonnet-4-5 on anthropic" would assert something false about the catalog and
    // send the operator to the wrong line, so the answer is deferred to the launch, which names the
    // environment variable.
    const dataRoot = await root();
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "anthropic"',
      'model = "claude-sonnet-4-5"',
      'credential_ref = "ohara://credential/anthropic"',
    ]);
    // No `api`: `registerProvider` throws "no api specified" for a chat model, so the runtime never
    // composes this registration.
    const declared = { models: [{ id: "claude-sonnet-4-5", name: "claude-sonnet-4-5" }] };

    expect(await gate(dataRoot, { OHARA_PROVIDER_ANTHROPIC: JSON.stringify(declared) })).toBeUndefined();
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

  it("reads the document once, so the two judgements cannot see different files", async () => {
    // A gate that parsed once and then re-read the file to judge the profile could start or refuse on a
    // document other than the one it validated — the seam a concurrent edit lands in. The read is the
    // fact, so it is what the check counts.
    const dataRoot = await root();
    await document(dataRoot, [
      "[profiles.default]",
      'provider = "anthropic"',
      'model = "claude-sonnet-4"',
      'credential_ref = "ohara://credential/anthropic"',
    ]);
    const read = vi.spyOn(ConfigurationFileService.prototype, "read");

    // Refused, so both judgements ran: the parse found no error and the profile named a model the
    // provider does not serve.
    expect((await gate(dataRoot))?.message).toContain("does not serve claude-sonnet-4");
    expect(read, "the gate read the document more than once").toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

});

/** The gate as the host calls it, with no declarations in the environment. */
function gate(dataRoot: string, environment: Record<string, string | undefined> = {}) {
  return startupConfigurationFailure(dataRoot, environment);
}
