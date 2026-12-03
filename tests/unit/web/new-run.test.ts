import { describe, expect, it } from "vitest";
import { INPUT_REFS, declaredProfiles, newRunReadiness, promptOf } from "../../../app/link/new-run.js";
import { profileSectionLines } from "../../support/configuration-documents.js";

/**
 * What the New Run dialog would start.
 *
 * `docs/app-experience.md` §New Run owns the readiness conditions and what each refusal must say; the
 * cases below name the condition each one exercises.
 */
// The dialog resolves a profile by the document alone — it never asks a provider whether a model is
// served — so the name here is carried through rather than chosen: `claude-sonnet-4` is what the
// expectations below quote.
const configuration = `${profileSectionLines({ model: "claude-sonnet-4" }).join("\n")}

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
      // `docs/pi-integration.md` §Which profile a launch resolves: the dialog carries every declared
      // profile and the reader picks one, because the document states no preference.
      profiles: [{
        id: "default",
        provider: "anthropic",
        model: "claude-sonnet-4",
        credentialRef: "ohara://credential/anthropic",
      }],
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

  it("reports a profile with no credential reference without asking for the secret", () => {
    // "never switch hosts automatically or request provider secrets."
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        // The section is complete except for the reference, which this case is about.
        text: profileSectionLines({ model: "claude-sonnet-4", credentialRef: "" }).join("\n"),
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

  it("reads every declared profile out of the document", () => {
    expect(declaredProfiles(configuration)).toEqual([{
      id: "default",
      provider: "anthropic",
      model: "claude-sonnet-4",
      credentialRef: "ohara://credential/anthropic",
    }]);
  });

  it("leaves out a section that is missing one of the three values", () => {
    // The host refuses such a section at the reference, so listing it would present a row a start cannot use.
    expect(declaredProfiles('[profiles.default]\nprovider = "anthropic"\n')).toEqual([]);
  });

  it("sends no prompt for a blank one", () => {
    // `prompt?` is optional, and an empty string would be a task that says nothing.
    expect(promptOf("   \n ")).toBeUndefined();
    expect(promptOf("  name the parser ")).toBe("name the parser");
  });
});

describe("which profiles the dialog offers", () => {
  it("offers every declared profile, in document order", () => {
    // `docs/pi-integration.md` §Which profile a launch resolves: "A launch names the profile it runs."
    // A dialog that showed one row could not let the reader name another, so the order the document holds
    // is the order the dialog offers: nothing about a name or a position makes one of them preferred.
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        text: [
          ...profileSectionLines({ profileId: "default", model: "claude-sonnet-4" }),
          "",
          ...profileSectionLines({ profileId: "house", model: "claude-sonnet-4-5" }),
        ].join("\n"),
        parseErrors: [],
      },
    });

    expect(readiness).toMatchObject({
      kind: "ready",
      profiles: [
        { id: "default", model: "claude-sonnet-4" },
        { id: "house", model: "claude-sonnet-4-5" },
      ],
    });
  });

  it("reports a document that declares no profile as having none, not as an unresolved one", () => {
    // §Configuration file makes a document with no profile legal, so the dialog names what is missing rather
    // than calling the document broken.
    const readiness = newRunReadiness({
      ...ready,
      configuration: { text: "[connection]\nport = 4511\n", parseErrors: [] },
    });

    expect(readiness).toMatchObject({ kind: "no_profile" });
    expect(readiness.kind === "no_profile" && readiness.next).toContain("[profiles.<id>]");
  });
});
