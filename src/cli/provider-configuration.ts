/**
 * The provider configuration a host registers with the Pi runtime.
 *
 * The value is the SDK's own `ProviderConfig`, and it is **validated** rather than
 * asserted. The host reads it from its environment as JSON, and a `as never` cast used to
 * stand where the check belongs: the registry accepts `streamSimple`, `models` and the
 * named connection fields, so a blob that parsed but had the wrong shape would be
 * registered as though a caller had declared it, and the failure would surface later
 * inside the runtime as a session that cannot authenticate.
 *
 * The check is deliberately shallow — every field the SDK declares is optional — and it
 * leaves an unknown extra key alone: the SDK ignores one, and refusing it would make a
 * host's own configuration unreadable for a field no document governs.
 */

import type { ProviderConfig } from "@earendil-works/pi-coding-agent";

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
