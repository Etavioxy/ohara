/**
 * Configuration documents a test builds when it is not exercising the document's shape.
 *
 * `docs/views/app-configuration.md` §Configuration file makes one TOML document the only
 * representation, so every lane that needs a profile writes that shape — a section under
 * `[profiles.<id>]` plus the `selected_profile` key that names it. Spelled once here rather
 * than in each fixture: a lane that hand-wrote it would keep passing the day the shape
 * changed, which is the drift a shared fixture exists to prevent.
 *
 * It lives under `tests/support/` rather than in a lane because the unit, integration and
 * e2e lanes all build one, and a fixture a single lane owned would make the others depend on
 * that lane.
 *
 * The defaults are values the catalog serves, so a case that is not exercising the catalog
 * resolves rather than refusing for a fact about Pi's own model list.
 */

/** The three values one `[profiles.<id>]` section holds, plus the id it is filed under. */
export interface ProfileDocument {
  profileId: string;
  provider: string;
  model: string;
  credentialRef: string;
}

const SERVED_PROFILE: Omit<ProfileDocument, "profileId"> = {
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  credentialRef: "ohara://credential/anthropic",
};

/**
 * The section a `[profiles.<id>]` header and its three values produce.
 *
 * Returned as lines rather than as text so a caller can place it among its own sections: a
 * fixture that returned one whole document could not be combined with the document a case is
 * actually about.
 */
export function profileSectionLines(overrides: Partial<ProfileDocument> = {}): string[] {
  const profile = { ...SERVED_PROFILE, profileId: "default", ...overrides };
  return [
    `[profiles.${profile.profileId}]`,
    `provider = "${profile.provider}"`,
    `model = "${profile.model}"`,
    `credential_ref = "${profile.credentialRef}"`,
  ];
}

/** The document-level key that names the shipped profile, or the id a case named. */
export function selectionLine(profileId = "default"): string {
  return `selected_profile = "${profileId}"`;
}

/** A selection and its matching section, which is the document a launch resolves. */
export function selectedProfileLines(overrides: Partial<ProfileDocument> = {}): string[] {
  const profile = { ...SERVED_PROFILE, profileId: "default", ...overrides };
  return [selectionLine(profile.profileId), "", ...profileSectionLines(profile)];
}

/** A selection and its section as one document, for a caller that needs text rather than lines. */
export function selectedProfileDocument(overrides: Partial<ProfileDocument> = {}): string {
  return `${selectedProfileLines(overrides).join("\n")}\n`;
}
