import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_PORT, configuredDiagnosticRetention, configuredPort, configuredRcloneRemote } from "../../../src/cli/host-settings.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-host-settings-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/host-connection-protocol.md:11`: "The local host binds `127.0.0.1` starting at
 * the configured port, default `4511`." `docs/views/app-configuration.md` §Configuration
 * file makes the one TOML document the authority: "There is no second representation
 * that could disagree with the file."
 */
describe("the configured port", () => {
  it("is read from the document", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), "[connection]\nport = 4599\n", "utf8");

    expect(configuredPort(dataRoot)).toBe(4599);
  });

  it("is absent when the document names none, so the caller's default applies", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), "[appearance]\ntheme = \"system\"\n", "utf8");

    // `undefined` rather than 4511: the caller decides what "not configured" means, and
    // a reader that answered 4511 would hide the difference between the document's
    // default and its absence.
    expect(configuredPort(dataRoot)).toBeUndefined();
    expect(DEFAULT_PORT).toBe(4511);
  });

  it("refuses a value outside the TCP range instead of clamping it", async () => {
    const dataRoot = await root();
    // "A value outside its declared range is rejected rather than clamped, because a
    // clamped value would be saved as if the user had chosen it."
    await writeFile(join(dataRoot, "config.toml"), "[connection]\nport = 70000\n", "utf8");
    expect(configuredPort(dataRoot)).toBeUndefined();

    await writeFile(join(dataRoot, "config.toml"), "[connection]\nport = 0\n", "utf8");
    expect(configuredPort(dataRoot)).toBeUndefined();

    await writeFile(join(dataRoot, "config.toml"), "[connection]\nport = 4511.5\n", "utf8");
    expect(configuredPort(dataRoot)).toBeUndefined();
  });

  it("ignores a missing document rather than failing the host", async () => {
    const dataRoot = await root();

    // A data root with no configuration file is the case before the first run writes
    // one, and the host still has to be able to start.
    expect(configuredPort(dataRoot)).toBeUndefined();
  });
});

/**
 * `docs/storage.md`: "Remote export invokes rclone against a user-configured crypt
 * remote; credential configuration remains host-only."
 */
describe("the configured rclone remote", () => {
  it("is read from the document", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), '[backup]\nrclone_remote = "crypt:ohara"\n', "utf8");

    expect(configuredRcloneRemote(dataRoot)).toBe("crypt:ohara");
  });

  it("is absent when no remote is configured, so the export stays local", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), "[backup]\n", "utf8");

    // `undefined` rather than a default remote: a host that invented one would run
    // rclone against a destination the user never named.
    expect(configuredRcloneRemote(dataRoot)).toBeUndefined();
  });

  it("ignores an empty value rather than passing it to rclone", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), '[backup]\nrclone_remote = ""\n', "utf8");

    expect(configuredRcloneRemote(dataRoot)).toBeUndefined();
  });
});

/**
 * `docs/storage.md`: "The store is bounded… the bound is deployment configuration rather
 * than a fixed number here. A full store drops its oldest records instead of refusing new
 * ones."
 */
describe("the configured diagnostic retention", () => {
  it("is read from the document", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), "[diagnostics]\nmax_entries = 5000\n", "utf8");

    expect(configuredDiagnosticRetention(dataRoot)).toBe(5000);
  });

  it("is absent when the deployment does not configure one", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "config.toml"), "[connection]\nport = 4511\n", "utf8");

    // The document refuses to name a number, so an unconfigured deployment keeps
    // everything rather than being silently bounded by a constant this code picked.
    expect(configuredDiagnosticRetention(dataRoot)).toBeUndefined();
  });

  it("refuses a value that is not a positive integer", async () => {
    for (const value of ["0", "-1", "1.5", '"many"']) {
      const dataRoot = await root();
      await writeFile(join(dataRoot, "config.toml"), `[diagnostics]\nmax_entries = ${value}\n`, "utf8");
      expect(configuredDiagnosticRetention(dataRoot), value).toBeUndefined();
    }
  });
});
