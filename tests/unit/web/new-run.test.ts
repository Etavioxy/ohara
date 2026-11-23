import { describe, expect, it } from "vitest";
import { defaultProfileOf, INPUT_REFS, newRunReadiness, promptOf } from "../../../app/link/new-run.js";

/**
 * `docs/app-experience.md` §New Run: "The dialog shows the configured launch host, its resolved model
 * profile and the About Me and Whither input references; an opening prompt is optional. The host is
 * not selectable in the dialog... Missing or unreachable host, denied start, unresolved profile,
 * missing credentials and unreadable inputs show their own reasons and next steps; never switch hosts
 * automatically or request provider secrets."
 */
const configuration = `[profiles.default]
provider = "anthropic"
model = "claude-sonnet-4"
credential_ref = "ohara://credential/anthropic"

[connection]
port = 4511
`;

const ready = {
  host: "http://127.0.0.1:4511",
  configuration: { text: configuration, parseErrors: [] },
  aboutMe: "# About Me\n",
  whither: "# Whither\n",
};

describe("what New Run would start", () => {
  it("names the host, the profile and the two input references", () => {
    const readiness = newRunReadiness(ready);

    expect(readiness).toEqual({
      kind: "ready",
      host: "http://127.0.0.1:4511",
      profile: { id: "default", provider: "anthropic", model: "claude-sonnet-4" },
      aboutMe: INPUT_REFS.aboutMe,
      whither: INPUT_REFS.whither,
    });
  });

  it("refuses with its own reason when no host is configured", () => {
    // The dialog never starts work on a host the reader did not choose, so there is nothing to fall
    // back to.
    const readiness = newRunReadiness({ ...ready, host: undefined });

    expect(readiness.kind).toBe("unavailable");
    expect(readiness.kind === "unavailable" && readiness.reason).toContain("No host is configured");
  });

  it("refuses when the configuration does not parse, naming the position", () => {
    // The host names where the document breaks; the dialog relays it rather than saying "invalid".
    const readiness = newRunReadiness({
      ...ready,
      configuration: { text: configuration, parseErrors: [{ line: 3, column: 12, message: "unexpected token" }] },
    });

    expect(readiness.kind === "unavailable" && readiness.reason).toContain("line 3, column 12");
  });

  it("refuses an unresolved profile rather than picking one", () => {
    const readiness = newRunReadiness({
      ...ready,
      configuration: { text: "[connection]\nport = 4511\n", parseErrors: [] },
    });

    expect(readiness.kind === "unavailable" && readiness.reason).toContain("no default model profile");
  });

  it("reports a profile with no credential reference without asking for the secret", () => {
    // "never switch hosts automatically or request provider secrets."
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        text: '[profiles.default]\nprovider = "anthropic"\nmodel = "claude-sonnet-4"\n',
        parseErrors: [],
      },
    });

    expect(readiness.kind).toBe("unavailable");
    expect(readiness.kind === "unavailable" && readiness.next).toContain("Install the credential");
    expect(JSON.stringify(readiness)).not.toContain("sk-");
  });

  it("refuses when an input cannot be read, which is not the same as empty", () => {
    const unreadable = newRunReadiness({ ...ready, whither: undefined });
    expect(unreadable.kind === "unavailable" && unreadable.reason).toContain("could not be read");

    // A readable but empty input is a warning the dialog shows, not a refusal: the contract says so
    // explicitly, so this stays `ready`.
    expect(newRunReadiness({ ...ready, aboutMe: "", whither: "" }).kind).toBe("ready");
  });

  it("reads the default profile out of the document the host writes on first run", () => {
    expect(defaultProfileOf(configuration)).toEqual({
      id: "default",
      provider: "anthropic",
      model: "claude-sonnet-4",
      credentialRef: "ohara://credential/anthropic",
    });
  });

  it("finds no profile in a document that declares none", () => {
    expect(defaultProfileOf("[connection]\nport = 4511\n")).toBeUndefined();
  });

  it("sends no prompt for a blank one", () => {
    // `prompt?` is optional, and an empty string would be a task that says nothing.
    expect(promptOf("   \n ")).toBeUndefined();
    expect(promptOf("  name the parser ")).toBe("name the parser");
  });
});
