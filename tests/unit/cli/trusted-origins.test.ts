import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuredTrustedClientOrigins } from "../../../src/cli/host-settings.js";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";

/**
 * The origins the configuration document enrols.
 *
 * `docs/views/app-configuration.md` §Sections puts trusted origins in the Connection section,
 * and §Configuration file makes the document the one authority: "The panel edits it; the host
 * reads it. There is no second representation that could disagree with the file." So an
 * enrolment is a TOML value, not a flag and not an environment variable.
 */

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-origins-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function document(sections: string[]): Promise<string> {
  const dataRoot = await root();
  seedConfiguration(dataRoot);
  await writeFile(join(dataRoot, CONFIGURATION_FILENAME), sections.join("\n") + "\n", "utf8");
  return dataRoot;
}

describe("the enrolled client origins", () => {
  it("reads the list the document writes", async () => {
    const dataRoot = await document([
      "[connection]",
      'port = 4511',
      'trusted_client_origins = ["app://ohara", "https://reader.example:8443"]',
    ]);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["app://ohara", "https://reader.example:8443"]);
  });

  it("is empty when the document enrols nothing", async () => {
    const dataRoot = await document(["[connection]", "port = 4511"]);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual([]);
  });

  it("keeps each entry exactly as written", async () => {
    // "the comparison does no prefix matching" applies to what is compared, so normalizing here
    // would change which origins the user enrolled — a trailing slash the client sends would be
    // the difference between admitted and refused, and the document is where that choice is made.
    const dataRoot = await document([
      "[connection]",
      'trusted_client_origins = ["app://ohara/", "https://Reader.Example"]',
    ]);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["app://ohara/", "https://Reader.Example"]);
  });

  it("refuses a value that is not a list of origins", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "A value outside its declared range
    // is rejected rather than clamped." An enrolment that silently did nothing would leave the
    // reader refused with nothing to see.
    const dataRoot = await document(["[connection]", 'trusted_client_origins = "app://ohara"']);

    expect(() => configuredTrustedClientOrigins(dataRoot)).toThrow(/trusted_client_origins/);
  });
});
