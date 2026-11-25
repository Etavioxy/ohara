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

  it("keeps an enrolled origin exactly as written", async () => {
    // The comparison is exact, so nothing is normalized on the way in: what the reader wrote is what is
    // compared. `https://reader.example` and `https://reader.example:443` are different strings and both
    // are kept as such, which is the trade a reader makes by writing one.
    const dataRoot = await document([
      "[connection]",
      'trusted_client_origins = ["app://ohara", "https://reader.example:8443"]',
    ]);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["app://ohara", "https://reader.example:8443"]);
  });

  it("refuses a value that cannot be an origin at all", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "A value outside its declared range is
    // rejected rather than clamped." An enrolment is "a whole origin, scheme and port included", so a
    // string that is not one enrols nothing — and silently enrolling nothing is exactly the failure the
    // reader refuses a scalar for: the client is refused with no way to see why.
    //
    // `docs/host-connection-protocol.md` §Discovery and trust names one of them directly: "`Origin:
    // null` is not a trusted desktop identity", so a document that lists it asked for something the host
    // will never do.
    for (const value of ["not-an-origin", "https://reader.example/path", "null", "app://ohara/", "file://x"]) {
      const dataRoot = await document(["[connection]", `trusted_client_origins = [${JSON.stringify(value)}]`]);
      expect(() => configuredTrustedClientOrigins(dataRoot), `${value} was accepted as an enrolment`).toThrow(
        /trusted_client_origins/,
      );
    }
  });

  it("refuses a port the browser would not send", async () => {
    // A browser serializes the origin it reports, and serialization drops the scheme's default port:
    // a page served at `https://reader.example:443` sends `https://reader.example`. Enrolling the
    // explicit form would therefore be an enrolment that can never match, which is the failure this
    // validator exists to prevent.
    for (const value of ["https://reader.example:443", "http://reader.example:80"]) {
      const dataRoot = await document(["[connection]", `trusted_client_origins = [${JSON.stringify(value)}]`]);
      expect(() => configuredTrustedClientOrigins(dataRoot), `${value} was accepted`).toThrow(/trusted_client_origins/);
    }
  });

  it("refuses an authority that is not a host and an optional port", async () => {
    // `new URL` refuses a non-numeric port, but a validator that only strips a trailing `:digits` and
    // then compares the rest as a host lets `reader.example:abc` through as a host name.
    for (const value of ["https://reader.example:abc", "https://reader.example:", "https://:443", "https://reader.example:99999"]) {
      const dataRoot = await document(["[connection]", `trusted_client_origins = [${JSON.stringify(value)}]`]);
      expect(() => configuredTrustedClientOrigins(dataRoot), `${value} was accepted`).toThrow(/trusted_client_origins/);
    }
  });

  it("accepts an origin without a port, and one on a port the browser keeps", async () => {
    // A non-default port survives serialization, so `:8443` is a real origin a browser can report. A
    // non-special scheme has no default port either, so `app://ohara` is kept as written.
    const dataRoot = await document([
      "[connection]",
      'trusted_client_origins = ["https://reader.example", "https://reader.example:8443", "app://ohara"]',
    ]);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual([
      "https://reader.example",
      "https://reader.example:8443",
      "app://ohara",
    ]);
  });

  it("accepts a scheme's shape without vouching for the scheme", async () => {
    // What the check decides is the value's shape, which the parser is the reference for. Whether a
    // platform's browsers send that scheme's origin at all is not knowable here — a packaged application,
    // an extension and a deployment's own scheme all send `Origin`, and none of them is on a list this
    // host could hold. So an enrolment of a scheme nothing on this machine sends is the reader's statement
    // about their deployment, not a malformed value: it is accepted and simply matches nothing.
    const dataRoot = await document(["[connection]", 'trusted_client_origins = ["mailto://reader.example"]']);

    expect(configuredTrustedClientOrigins(dataRoot)).toEqual(["mailto://reader.example"]);
  });

  it("refuses a value that is not a list of origins", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "A value outside its declared range
    // is rejected rather than clamped." An enrolment that silently did nothing would leave the
    // reader refused with nothing to see.
    const dataRoot = await document(["[connection]", 'trusted_client_origins = "app://ohara"']);

    expect(() => configuredTrustedClientOrigins(dataRoot)).toThrow(/trusted_client_origins/);
  });
});
