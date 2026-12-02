import { describe, expect, it } from "vitest";
import { INPUT_REFS, newRunReadiness, promptOf, selectedProfileOf } from "../../../app/link/new-run.js";
import { profileSectionLines, selectedProfileLines, selectionLine } from "../../support/configuration-documents.js";

/**
 * What the New Run dialog would start.
 *
 * `docs/app-experience.md` §New Run owns the readiness conditions and what each refusal must say; the
 * cases below name the condition each one exercises.
 */
// The dialog resolves a profile by the document alone — it never asks a provider whether a model is
// served — so the name here is carried through rather than chosen: `claude-sonnet-4` is what the
// expectations below quote.
const configuration = `${selectedProfileLines({ model: "claude-sonnet-4" }).join("\n")}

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

    // A document that selects nothing is legal, so this is `no_selection` rather than a broken
    // document; the case `reports a document that selects nothing` below pins what it says.
    expect(readiness.kind).toBe("no_selection");
  });

  it("reports a profile with no credential reference without asking for the secret", () => {
    // "never switch hosts automatically or request provider secrets."
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        // The section is complete except for the reference, which this case is about.
        text: selectedProfileLines({ model: "claude-sonnet-4", credentialRef: "" }).join("\n"),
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

  it("reads the selected profile out of the document", () => {
    expect(selectedProfileOf(configuration)).toEqual({
      kind: "selected",
      profile: {
        id: "default",
        provider: "anthropic",
        model: "claude-sonnet-4",
        credentialRef: "ohara://credential/anthropic",
      },
    });
  });

  it("finds no selection in a document that states none", () => {
    expect(selectedProfileOf("[profiles.default]\nprovider = \"anthropic\"\n")).toEqual({ kind: "none" });
  });

  it("sends no prompt for a blank one", () => {
    // `prompt?` is optional, and an empty string would be a task that says nothing.
    expect(promptOf("   \n ")).toBeUndefined();
    expect(promptOf("  name the parser ")).toBe("name the parser");
  });
});

describe("which profile the document selects", () => {
  /** A selection followed by the sections it names. `sections` is built, not quoted. */
  const selecting = (id: string, sections: string[]) => `${selectionLine(id)}\n\n${sections.join("\n")}`;

  it("starts on the selected profile rather than the first one declared", () => {
    // `docs/pi-integration.md` §Which profile a launch resolves: "A launch that names none uses the
    // document's `selected_profile`, because a launch that picked a section by its name or its position
    // would answer the model question with a guess." Here the first section is not the selected one.
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        // Two profiles, so the case can be one where position and selection disagree.
        text: selecting("house", [
          ...profileSectionLines({ profileId: "default", model: "claude-sonnet-4" }),
          "",
          ...profileSectionLines({ profileId: "house", model: "claude-sonnet-4-5" }),
        ]),
        parseErrors: [],
      },
    });

    expect(readiness).toMatchObject({ kind: "ready", profile: { id: "house", model: "claude-sonnet-4-5" } });
  });

  it("reports a document that selects nothing as no selection, not as an unresolved profile", () => {
    // §Configuration file makes selecting nothing legal, so the dialog names the missing choice and the
    // field that states it. `unavailable` would call the document broken, which it is not.
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        text: '[profiles.default]\nprovider = "anthropic"\nmodel = "claude-sonnet-4-5"\ncredential_ref = "ohara://credential/anthropic"\n',
        parseErrors: [],
      },
    });

    expect(readiness).toMatchObject({ kind: "no_selection" });
    expect(readiness.kind === "no_selection" && readiness.next).toContain("selected_profile");
  });

  it("reports a selection naming a section the document does not declare", () => {
    const readiness = newRunReadiness({
      ...ready,
      configuration: {
        text: selecting("house", profileSectionLines({ profileId: "default" })),
        parseErrors: [],
      },
    });

    expect(readiness).toMatchObject({ kind: "broken_selection", selectedId: "house" });
  });
});
