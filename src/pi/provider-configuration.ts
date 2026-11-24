/**
 * The provider configuration a host registers with the Pi runtime.
 *
 * Two sources, and the distinction between them is the module's whole subject: a **declaration**
 * the host operator wrote, read from the environment as JSON, and the runtime's **own catalog** for
 * a provider Pi already serves.
 *
 * A declaration is the SDK's own `ProviderConfig`, and it is validated rather than asserted. An
 * `as never` cast used to stand where the check belongs: the registry accepts `streamSimple`,
 * `models` and the named connection fields, so a blob that parsed but had the wrong shape would be
 * registered as though a caller had declared it, and the failure would surface later inside the
 * runtime as a session that cannot authenticate. The check is deliberately shallow — every field the
 * SDK declares is optional — and it leaves an unknown extra key alone: the SDK ignores one, and
 * refusing it would make a host's own configuration unreadable for a field no document governs.
 *
 * A catalog entry is not validated, because there is nothing to validate: the host supplies no
 * configuration for it, only the credential, and the endpoint and request shape are the runtime's.
 * What both paths answer with is `ProviderConfig`, and `providerRegistrationOf` says which of the two
 * ways a provider can be unusable it is when there is none.
 */

import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { cataloguedProviders } from "./model-catalog.js";

/** The environment variable a provider's declaration is read from. */
export function providerVariable(providerId: string): string {
  return `OHARA_PROVIDER_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

/**
 * The declaration for one provider, or `undefined`.
 *
 * `undefined` covers three cases: the variable is absent, it does not parse, or what it parses to is
 * not a provider. Absence is a different fact from the other two, and `providerRegistrationOf` asks
 * about the variable first so that a declaration which is present and unreadable is reported rather
 * than read as "nothing was declared" — `docs/views/app-configuration.md` §Credentials and
 * permissions requires exactly that distinction.
 */
export function providerConfigurationOf(
  providerId: string,
  environment: Record<string, string | undefined>,
): ProviderConfig | undefined {
  const raw = environment[providerVariable(providerId)];
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return isProviderConfig(parsed) ? parsed : undefined;
}

/** Reports whether a parsed value has the shape the SDK's registry accepts. */
export function isProviderConfig(value: unknown): value is ProviderConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const field of ["name", "baseUrl", "apiKey", "api"] as const) {
    const declared = record[field];
    if (declared !== undefined && typeof declared !== "string") return false;
  }
  if (record["streamSimple"] !== undefined && typeof record["streamSimple"] !== "function") return false;
  const models = record["models"];
  if (models !== undefined && !Array.isArray(models)) return false;
  return true;
}

/**
 * Why a provider cannot be registered, when it cannot be.
 *
 * Two absences with two different answers, kept apart because they are told apart to the reader.
 * `docs/views/app-configuration.md` §Credentials and permissions: a declaration that is present and
 * unreadable is a configuration error to report, not an absence to ignore in favor of the catalog
 * entry — the operator who wrote one stated where that provider points.
 */
export type ProviderRefusal =
  | { source: "unreadable-declaration"; variable: string }
  | { source: "unknown-provider" };

/**
 * What to register for one provider before opening a session, or the reason there is none.
 *
 * `docs/pi-integration.md` §Model profile resolution splits the two ways a provider is served: "A
 * built-in provider resolves without any extra declaration... A custom provider needs a provider
 * configuration on the host side." The empty config is a real answer there, not an absence, so the
 * two are separated by `ok` rather than by comparing the config to `{}`.
 *
 * - a declaration the host was given, when it parses, is the registration;
 * - a provider the catalog serves with no declaration registers with an empty config, which leaves the
 *   runtime's own endpoint and request shape in place and lets the caller add only the credential;
 * - a declaration that is present and does not parse is `unreadable-declaration`, naming the variable
 *   to fix;
 * - a provider the catalog does not serve and the host was not given is `unknown-provider`.
 */
export type ProviderResolution =
  | { ok: true; provider: string; config: ProviderConfig; source: "declared" | "catalogued" }
  | { ok: false; provider: string; refusal: ProviderRefusal };

export function providerRegistrationOf(
  providerId: string,
  environment: Record<string, string | undefined>,
): ProviderResolution {
  const variable = providerVariable(providerId);
  if (environment[variable] !== undefined) {
    const config = providerConfigurationOf(providerId, environment);
    return config === undefined
      ? { ok: false, provider: providerId, refusal: { source: "unreadable-declaration", variable } }
      : { ok: true, provider: providerId, config, source: "declared" };
  }
  // `docs/pi-integration.md` §Model profile resolution: a built-in provider "resolves without any
  // extra declaration", and the catalog is read in the integration module
  // (`src/pi/model-catalog.ts`) rather than here.
  return cataloguedProviders().includes(providerId)
    ? { ok: true, provider: providerId, config: {}, source: "catalogued" }
    : { ok: false, provider: providerId, refusal: { source: "unknown-provider" } };
}

/**
 * What this host would make of `model` on `provider`, asked the way a launch asks.
 *
 * The runtime is the answer, not a list of ids: a declared `models` entry can name a model the chat
 * lookup does not serve (`type: "image"` passes an id comparison and fails `getModel`), and `getModel`
 * is the call the port makes before opening a session. So this asks the same library the same question
 * over the same registration, rather than answering it a second way that can drift. Pi-integration
 * §Model profile resolution: "A model name written into configuration must resolve to an entry in the
 * catalog. A name the catalog does not offer is an explicit launch failure rather than a fallback to a
 * neighbouring model."
 *
 * The three answers are told apart because they are three different facts about three different
 * things, and only one of them is about the catalog. A declaration the runtime will not compose is a
 * fault in the declaration — it never gets as far as the catalog — so reporting it as "the catalog
 * does not serve this name" would assert something false about the catalog and send the operator to the
 * wrong line. That one belongs to the launch, which reports a declaration fault naming the variable.
 *
 * The credential is not part of this: resolution asks what the provider serves, and a launch reads the
 * value at request time. An empty one is enough to register.
 */
export type ModelResolution = "resolved" | "unserved" | "unusable-declaration";

export async function modelResolutionOf(
  resolution: ProviderResolution,
  model: string,
): Promise<ModelResolution> {
  // A provider this host cannot register is not a statement about the catalog at all, so it is not
  // folded into `unserved`: the caller that asks is asking whether a launch would resolve this name, and
  // "the catalog does not serve it" would be the wrong answer for a provider nobody configured.
  if (!resolution.ok) return "unusable-declaration";
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
  try {
    runtime.registerProvider(resolution.provider, resolution.config);
  } catch {
    return "unusable-declaration";
  }
  return runtime.getModel(resolution.provider, model) === undefined ? "unserved" : "resolved";
}

/**
 * The sentence a refusal becomes, for the two places that report one.
 *
 * Onboarding's report takes the text before the first colon as the error code
 * (`src/cli/onboarding.ts`), so the prefix is a code and not decoration; the port prints the whole
 * sentence. Both name what to fix, which is the difference the refusal type exists to keep.
 */
export function refusalMessageOf(providerId: string, refusal: ProviderRefusal): string {
  return refusal.source === "unreadable-declaration"
    ? `provider_not_configured: ${refusal.variable} is set but does not read as a provider configuration`
    : `provider_not_configured: ${providerId} is not configured on this host`;
}

/**
 * The error a reporter throws for a refusal.
 *
 * The `code` is set as well as the prefixed message, because the two audiences are different: the CLI
 * classifies a failure by `code` (`src/cli/run-executable.ts`) and never parses prose, while
 * onboarding's report takes the text before the first colon. A message-only error would be classified
 * as `unexpected_failure` by the first and read correctly by the second.
 */
export function refusalErrorOf(providerId: string, refusal: ProviderRefusal): Error & { code: string } {
  return Object.assign(new Error(refusalMessageOf(providerId, refusal)), { code: "provider_not_configured" });
}

/**
 * The refusal a launch reports when the profile names a model its provider does not serve.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A name the catalog does not offer is an explicit
 * launch failure rather than a fallback to a neighbouring model." This is the launch's sentence. The
 * verification that cannot be sent for the same name is a different fact with its own report
 * (`verification_unavailable`, in `provider-target.ts`) — a verification failure is what
 * `docs/onboarding.md` §Verification records, and it is not a launch.
 */
export function unservedModelError(providerId: string, model: string): Error & { code: string } {
  return Object.assign(
    new Error(`model_unavailable: ${model} is not served by ${providerId}`),
    { code: "model_unavailable" },
  );
}

/**
 * Registers a provider with the runtime, or reports the declaration the runtime would not compose.
 *
 * The reader accepting a declaration and Pi being able to build a provider out of it are two different
 * questions: `models` with no `api` parses and is refused, so a caller that registered unchecked got
 * Pi's own sentence (`Provider in-house, model house-1: no "api" specified`) with no code, which the
 * CLI classified as an unavailable host and told the caller to retry. Both callers — the session port
 * and onboarding's verification — register through this, so the fault is reported the same way at both:
 * as the host misconfiguration it is, naming the variable to edit and keeping Pi's reason.
 *
 * `docs/views/app-configuration.md` §Credentials and permissions: such a declaration "is a host
 * misconfiguration and is reported as one rather than ignored in favor of the catalog entry".
 */
export function registerProviderWith(
  runtime: { registerProvider(provider: string, config: ProviderConfig): void },
  providerId: string,
  config: ProviderConfig,
  credential: string,
): void {
  try {
    runtime.registerProvider(providerId, { ...config, apiKey: credential });
  } catch (error) {
    throw Object.assign(
      new Error(
        `provider_declaration_unusable: ${providerVariable(providerId)} is present and readable, but the `
        + `runtime cannot build a provider from it: ${error instanceof Error ? error.message : String(error)}`,
      ),
      { code: "provider_declaration_unusable" },
    );
  }
}
