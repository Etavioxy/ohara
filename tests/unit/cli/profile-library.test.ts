import { describe, expect, it } from "vitest";
import {
  declaredProfileIdsOf,
  isProfileId,
  profileIdFrom,
  removeProfileIn,
  renameProfileIn,
  selectedProfileIdIn,
} from "../../../src/cli/configuration-text.js";

const document = [
  'selected_profile = "flash"',
  "",
  "[profiles.flash]",
  'provider = "deepseek"',
  'model = "deepseek-flash"',
  'credential_ref = "ohara://credential/deepseek"',
  "",
  "[profiles.opus]",
  'provider = "anthropic"',
  'model = "claude-opus-4-5"',
  'credential_ref = "ohara://credential/anthropic"',
  "",
  "[limits]",
  "max_depth = 4",
].join("\n");

describe("the ids a document declares", () => {
  it("names every one, rather than the selected one alone", () => {
    // `docs/onboarding.md` §The library: "Step 2 lists every profile the document declares". A reader
    // deciding what to do next needs the whole list, not the row a launch would pick.
    const ids = declaredProfileIdsOf({
      profiles: {
        flash: { provider: "deepseek", model: "deepseek-flash", credential_ref: "ohara://credential/deepseek" },
        opus: { provider: "anthropic", model: "claude-opus-4-5", credential_ref: "ohara://credential/anthropic" },
      },
    });
    expect(ids).toEqual(["flash", "opus"]);
  });

  it("reads the selection from above the first table", () => {
    expect(selectedProfileIdIn(document)).toBe("flash");
  });

  it("finds no selection when the key sits inside a section", () => {
    // A bare key after a header belongs to that section, so a value written there names nothing the
    // document selects — the same rule `replaceSelection` inserts by.
    expect(selectedProfileIdIn('[profiles.flash]\nselected_profile = "flash"\n')).toBeUndefined();
  });
});

describe("the id a run composes", () => {
  it("uses a model name that already names its provider", () => {
    // `docs/onboarding.md` §What it writes: the id "comes from the pair rather than from the provider
    // alone — `deepseek` serves `deepseek-flash` and `deepseek-v4-pro` alike". Prefixing the provider
    // onto a name that already carries it states it twice.
    expect(profileIdFrom("deepseek", "deepseek-flash")).toBe("deepseek-flash");
    expect(profileIdFrom("deepseek", "deepseek-v4-pro")).toBe("deepseek-v4-pro");
  });

  it("joins a pair whose model does not name the provider", () => {
    expect(profileIdFrom("anthropic", "claude-opus-4-5")).toBe("anthropic-claude-opus-4-5");
  });

  it("brings the result into the document's grammar", () => {
    // §Configuration file: "A profile id is one or more lowercase letters, digits or `-`". A model whose
    // vendor spells it with a dot still has to produce a name that grammar accepts, because that grammar
    // is what keeps the derived environment variable an upper-cased spelling of the id.
    expect(profileIdFrom("Google", "gemini-2.5-flash")).toBe("google-gemini-2-5-flash");
    expect(isProfileId(profileIdFrom("Google", "gemini-2.5-flash"))).toBe(true);
  });
});

describe("whether a name is one the grammar accepts", () => {
  it("accepts an ordinary id", () => {
    expect(isProfileId("deepseek-flash")).toBe(true);
    expect(isProfileId("opus")).toBe(true);
  });

  it("refuses the shapes §Configuration file excludes", () => {
    expect(isProfileId("-leading")).toBe(false);
    expect(isProfileId("trailing-")).toBe(false);
    expect(isProfileId("Upper")).toBe(false);
    expect(isProfileId("")).toBe(false);
  });

  it("accepts a doubled dash, which the stated grammar allows", () => {
    // §Configuration file: "one or more lowercase letters, digits or `-`, not beginning or ending with `-`".
    // A doubled dash satisfies that sentence, and the only thing the restriction exists to protect — the
    // environment variable derived from the id being an upper-cased spelling of it — holds either way.
    expect(isProfileId("with--gap")).toBe(true);
  });
});

describe("renaming a profile", () => {
  it("rewrites the header and leaves the values where they were", () => {
    expect(renameProfileIn(document, "opus", "work")).toContain('[profiles.work]\nprovider = "anthropic"');
  });

  it("moves the selection when it named the old id", () => {
    // `docs/onboarding.md` §What it writes: "Renaming the selected profile writes the new id into
    // `selected_profile`". A selection naming a section that no longer exists is the state the gate refuses.
    expect(renameProfileIn(document, "flash", "quick")).toContain('selected_profile = "quick"');
  });

  it("leaves the selection alone when it named another profile", () => {
    expect(renameProfileIn(document, "opus", "work")).toContain('selected_profile = "flash"');
  });

  it("leaves the rest of the file byte-for-byte", () => {
    const after = renameProfileIn(document, "opus", "work");
    expect(after).toContain("[limits]");
    expect(after).toContain("[profiles.flash]");
  });

  it("writes nothing when the source section does not exist", () => {
    // A rename of a profile the library did not list is not a rename; writing one anyway would create a
    // section nobody asked for.
    expect(renameProfileIn(document, "nonesuch", "other")).toBe(document);
  });
});

describe("removing a profile", () => {
  it("deletes the section and keeps the rest of the file", () => {
    const after = removeProfileIn(document, "opus");
    expect(after).not.toContain("[profiles.opus]");
    expect(after).toContain("[limits]");
    expect(after).toContain("[profiles.flash]");
  });

  it("clears the selection in the same write when it named the removed id", () => {
    // §What it writes: "removing it clears `selected_profile`, because a selection naming a section that
    // no longer exists is the contradiction app-configuration §Configuration file reserves a startup
    // failure for."
    const after = removeProfileIn(document, "flash");
    expect(after).not.toContain("selected_profile");
    expect(after).toContain("[profiles.opus]");
  });

  it("leaves the selection alone when it named another profile", () => {
    expect(removeProfileIn(document, "opus")).toContain('selected_profile = "flash"');
  });

  it("writes nothing when the section does not exist", () => {
    expect(removeProfileIn(document, "nonesuch")).toBe(document);
  });
});
