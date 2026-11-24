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
 * What both paths answer with is `ProviderConfig`, and only the empty object distinguishes the
 * second — see `providerRegistrationOf`.
 */

import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { cataloguedProviders } from "../pi/model-catalog.js";

/** The environment variable a provider's declaration is read from. */
export function providerVariable(providerId: string): string {
  return `OHARA_PROVIDER_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

/**
 * The declaration for one provider, or `undefined`.
 *
 * `undefined` covers three cases on purpose, and they are one answer: the variable is
 * absent, it does not parse, or what it parses to is not a provider. A caller that could
 * tell them apart would be tempted to register the third.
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
 * A registration the host can hand the runtime, and where it came from.
 *
 * The two cases carry the same `ProviderConfig` shape but not the same claim, and the difference is
 * what the host may say about it: a `declared` one is the operator's own validated statement, while a
 * `catalogued` one is the runtime's own entry with only a credential added. Keeping the source in the
 * type rather than in a comment is what stops a caller from reading an empty object as "declared
 * nothing" — the empty object is a real registration, and only `undefined` means refused.
 */
export type ProviderRegistration =
  | { source: "declared"; config: ProviderConfig }
  | { source: "catalogued"; config: ProviderConfig };

/**
 * What to register for one provider before opening a session, or `undefined` when it cannot be used.
 *
 * `docs/pi-integration.md` §Model profile resolution splits the two cases: "A built-in provider
 * resolves without any extra declaration... A custom provider needs a provider configuration on the
 * host side." So:
 *
 * - a declaration the host was given, when it parses, comes back as `declared`;
 * - a provider the catalog serves with no declaration comes back as `catalogued` with an empty
 *   config, which leaves the runtime's own endpoint and request shape in place and lets the caller add
 *   only the credential;
 * - `undefined` when a custom provider has no declaration, or when a declaration was given and did
 *   not parse — a broken declaration is not an invitation to fall back to the catalog entry, because
 *   the operator who wrote it meant to point somewhere else.
 */
export function providerRegistrationOf(
  providerId: string,
  environment: Record<string, string | undefined>,
): ProviderRegistration | undefined {
  const raw = environment[providerVariable(providerId)];
  if (raw !== undefined) {
    const config = providerConfigurationOf(providerId, environment);
    return config === undefined ? undefined : { source: "declared", config };
  }
  // `docs/pi-integration.md` §Model profile resolution: a built-in provider "resolves without any
  // extra declaration", and the catalog is read in the integration module
  // (`src/pi/model-catalog.ts`) rather than here.
  return cataloguedProviders().includes(providerId) ? { source: "catalogued", config: {} } : undefined;
}
