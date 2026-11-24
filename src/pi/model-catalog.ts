/**
 * What Pi's own model catalog serves.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A built-in provider resolves without any extra
 * declaration: when `provider` names an entry in Pi's own catalog, the host resolves the model by that
 * name and supplies only the value taken from the credential reference." And: "A model name written
 * into configuration must resolve to an entry in the catalog. A name the catalog does not offer is an
 * explicit launch failure rather than a fallback to a neighbouring model."
 *
 * The catalog is read from the package rather than listed here, and it lives here rather than in a
 * caller because the same document's header keeps Pi-specific API knowledge in the integration module.
 *
 * The host refuses a name through the runtime — `modelResolutionOf` registers the provider and asks
 * `getModel`, which is the same call a launch makes. `servesModel` below is that question answered from
 * the catalog's own list, and nothing in production reads it: two ways to answer would be two answers,
 * and the one that drifted would decide what the host refuses. It is kept for the checks that have to
 * state what Pi's catalog carries without standing up a runtime.
 */

import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";

/** The provider ids Pi's catalog serves. */
export function cataloguedProviders(): string[] {
  return getBuiltinProviders();
}

/**
 * Whether `provider` serves `model` by exactly that name.
 *
 * Exact, because the name is the model identity the user selected: the catalog also lists dated
 * snapshots and neighbouring sizes, and treating a prefix match as a hit would substitute one for the
 * name that was written.
 */
export function servesModel(provider: string, model: string): boolean {
  if (!cataloguedProviders().includes(provider)) return false;
  const served = getBuiltinModels(provider as Parameters<typeof getBuiltinModels>[0]);
  return served.some((entry) => entry.id === model);
}
