import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigurationFileService } from "../../../src/host/configuration-service.js";
import { seedConfiguration } from "../../../src/host/configuration-file.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-config-parse-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/views/app-configuration.md` §Configuration file: "An existing file is never
 * overwritten, and a file that fails to parse is reported rather than replaced with
 * defaults."
 *
 * The host read the document without looking at its parse errors, so a malformed file and
 * an absent one were the same input: it served the compiled defaults and the user, who had
 * edited a value, was told nothing. Reporting is what makes the failure visible and what
 * keeps "the file is the authority" from meaning "unless it is broken".
 */
describe("a configuration that does not parse", () => {
  it("carries the position of the first error rather than an empty document", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await writeFile(join(dataRoot, "config.toml"), "[connection\nport = 4511\n", "utf8");

    const read = new ConfigurationFileService(dataRoot).read();

    // The reader reports it; the host's startup turns this into a refusal. Both halves
    // matter: a reader that swallowed the error could not be checked, and a host that
    // ignored it would serve defaults for a file the user edited.
    expect(read.parseErrors.length).toBeGreaterThan(0);
    expect(read.parseErrors[0]?.line).toBeGreaterThan(0);
    // The text is still returned, so the panel can show what the user wrote.
    expect(read.text).toContain("[connection");
  });

  it("reports nothing for the document the host itself writes", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    // The seeded document is the one shape the host guarantees; a parse error here would
    // mean every first run refuses to start.
    expect(new ConfigurationFileService(dataRoot).read().parseErrors).toEqual([]);
  });
});
