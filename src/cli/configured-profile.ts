/**
 * The Model Profile the configuration document names.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation that
 * could disagree with the file." And `docs/onboarding.md` §Observable checks: "A completed onboarding
 * leaves one profile written."
 *
 * Onboarding writes `[profiles.default]` — provider, model and credential reference — and
 * the serving host used to resolve profiles only from a store row or an `OHARA_PROFILE_*`
 * variable. A user could therefore complete onboarding successfully and have the first
 * real run resolve nothing: the check verified by calling the provider directly, so it
 * reported success for a configuration the host never read. This module is the reader that
 * closes that gap, and it is the document's own shape rather than a second one.
 *
 * The credential is a *reference* here, never a value: the file holds
 * `credential_ref = "ohara://credential/anthropic"`, and the value lives in the secret
 * store.
 */

import { ConfigurationFileService } from "../host/configuration-service.js";
import type { ModelProfileRecord } from "../pi/model-profile.js";
import { modelResolutionOf, providerRegistrationOf } from "../pi/provider-configuration.js";

/**
 * The profile onboarding writes, and the one a launch resolves when it names none.
 *
 * `docs/onboarding.md` §Observable checks: "A completed onboarding leaves one profile written", and it
 * is written to `[profiles.default]`. The section id is spelled once here and the reference is derived
 * from it, so the section the gate judges, the section onboarding writes and the profile a launch
 * resolves cannot be three different ones. A reference naming a different id would resolve nothing,
 * which would make a completed onboarding a configuration the first launch never reads.
 */
export const DEFAULT_PROFILE_ID = "default";

/** The reference a launch uses when it names no profile: the document's `[profiles.default]`. */
export const DEFAULT_PROFILE_REF = `ohara://configuration/${DEFAULT_PROFILE_ID}?revision=1`;

/** The section `[profiles.<id>]` a profile is written under. */
export function configuredProfile(
  dataRoot: string,
  profileId: string,
): ModelProfileRecord | undefined {
  return profileOf(new ConfigurationFileService(dataRoot).read().value, profileId);
}

/** The same record, read from a document the caller has already parsed. */
function profileOf(value: { [key: string]: unknown }, profileId: string): ModelProfileRecord | undefined {
  const profiles = value["profiles"];
  if (typeof profiles !== "object" || profiles === null) return undefined;
  const profile = (profiles as Record<string, unknown>)[profileId];
  if (typeof profile !== "object" || profile === null) return undefined;
  const record = profile as Record<string, unknown>;
  const provider = record["provider"];
  const model = record["model"];
  const credentialRef = record["credential_ref"];
  // A section without these three is not a profile: resolving it would produce a launch
  // that fails inside the session instead of at the reference.
  if (typeof provider !== "string" || typeof model !== "string" || typeof credentialRef !== "string") {
    return undefined;
  }
  const settings = record["settings"];
  const capabilities = record["capabilities"];
  return {
    id: profileId,
    // The document has no per-profile revision, so the profile is revision 1 of itself.
    // A reference that pins a later revision does not resolve, which is the honest answer:
    // nothing here has produced one.
    revision: "1",
    provider,
    model,
    settings: typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>) : {},
    credentialRef,
    // `docs/pi-integration.md` §Model Profile resolution: "`capabilities` names what the
    // profile can do… a capability absent from this list is not available." The document
    // does not carry the list yet, so it is the one every profile a user can configure has:
    // the sessions this host opens all use tools.
    capabilities: Array.isArray(capabilities)
      ? capabilities.filter((capability): capability is string => typeof capability === "string")
      : ["tool_use"],
  };
}

/**
 * Why the default profile in a parsed configuration document cannot be launched.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A model name written into configuration must
 * resolve to an entry in the catalog. A name the catalog does not offer is an explicit launch failure
 * rather than a fallback to a neighbouring model." And `docs/views/app-configuration.md`
 * §Configuration file: "a name the catalog does not serve is an explicit startup failure".
 *
 * Takes the parsed value rather than the data root, so the judgement is made about the document that
 * was already read and validated instead of a second read that could see a different file.
 *
 * "The catalog" is read through the same resolution the launch uses, because a declared `models` list
 * replaces it for that provider: judging by the catalog alone would refuse a launch the host would have
 * accepted. A profile the environment supplies instead — a scenario's, before there is a document — is
 * not this document's default and is not judged here.
 *
 * A section missing one of the three values is not a profile (`configuredProfile` says so), and that is
 * not one of the two startup failures the contract names: `docs/pi-integration.md` §Model profile
 * resolution puts "an unresolvable reference" in the launch lane, where the reference is what fails.
 * Reporting it here would be a third startup failure no document owns. The rule is the same whichever
 * of the three is missing, which is why the judgement goes through `profileOf` rather than over the
 * raw section: a section with a model and no provider is as much not-a-profile as one with no model.
 *
 * A declaration that is present and does not read is not this gate's answer either, and for the same
 * reason: `docs/pi-integration.md` §Model profile resolution has it "reported rather than replaced by
 * the catalog's entry", and the launch is where that report happens, naming the variable. Failing
 * startup on it would be a third startup failure, and it would blame the configuration file for a fault
 * in the environment — the file is not what does not read.
 *
 * A declaration that reads but that the runtime will not compose is the same kind of fault with the
 * same owner: the reader accepted it, so nothing about the catalog is in question, and reporting "the
 * catalog does not serve this name" would be a false statement about the catalog. Only a registration
 * the runtime composed answers this gate, which is why `modelResolutionOf` reports three facts rather
 * than a boolean.
 */
export async function profileRefusalOf(
  value: { [key: string]: unknown },
  environment: Record<string, string | undefined> = {},
): Promise<string | undefined> {
  const profile = profileOf(value, DEFAULT_PROFILE_ID);
  if (profile === undefined) return undefined;
  const resolution = providerRegistrationOf(profile.provider, environment);
  // Only a provider this host can register says anything about the catalog. A declaration that does not
  // read, and a provider this host was never told about, are both facts about the declaration rather
  // than about the name — `docs/pi-integration.md` §Model profile resolution puts both in the launch
  // lane, where the sentence can name the variable or the provider instead of the model.
  if (!resolution.ok) return undefined;
  const answer = await modelResolutionOf(resolution, profile.model);
  return answer === "unserved"
    ? `the model catalog does not serve ${profile.model} on ${profile.provider}`
    : undefined;
}
