/**
 * The Model Profile the configuration document names.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation that
 * could disagree with the file." And `docs/onboarding.md` §Result: "A completed onboarding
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
import { cataloguedProviders, servesModel } from "../pi/model-catalog.js";
import type { ModelProfileRecord } from "../pi/model-profile.js";

/** The section `[profiles.<id>]` a profile is written under. */
export function configuredProfile(
  dataRoot: string,
  profileId: string,
): ModelProfileRecord | undefined {
  const profiles = new ConfigurationFileService(dataRoot).read().value["profiles"];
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
 * Why the document's default profile cannot be launched, or `undefined` when it can.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A model name written into configuration must
 * resolve to an entry in the catalog. A name the catalog does not offer is an explicit launch failure
 * rather than a fallback to a neighbouring model." And `docs/views/app-configuration.md`
 * §Configuration file: "a name the catalog does not serve is an explicit startup failure".
 *
 * A host that started anyway would serve a data root whose first Run fails at the provider, which is
 * the failure the contract wants reported at startup, where it names the file and the two values a
 * person has to change. A profile the environment supplies instead — a scenario's, before there is a
 * document — is not this document's default and is not judged here.
 */
export function defaultProfileRefusal(dataRoot: string): string | undefined {
  const profile = configuredProfile(dataRoot, "default");
  if (profile === undefined) return undefined;
  if (!cataloguedProviders().includes(profile.provider)) {
    // A custom provider is legitimate and its models are the operator's: the catalog says nothing
    // about one, so the only judgement left is the two names being present.
    return undefined;
  }
  if (servesModel(profile.provider, profile.model)) return undefined;
  return `the model catalog does not serve ${profile.model} on ${profile.provider}`;
}
