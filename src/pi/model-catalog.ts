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

import { builtinProviders, getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";

/** The provider ids Pi's catalog serves. */
export function cataloguedProviders(): string[] {
  return getBuiltinProviders();
}

/**
 * One provider as the catalog declares it: its name, its endpoint and which auth methods it has.
 *
 * `docs/onboarding.md` §Credential: the choices come "from the provider's own `auth` declaration in the
 * catalog, not from a table this command keeps". Reading them here is what makes that possible: the
 * declaration says whether browser sign-in exists for this provider, and the display name and label are
 * the catalog's own words rather than a second name invented by the command.
 */
export interface CataloguedProvider {
  readonly id: string;
  /** The catalog's display name, e.g. `Anthropic`. */
  readonly name: string;
  /** Whether the provider declares a key it can be given. */
  readonly acceptsApiKey: boolean;
  /** Whether the provider declares an OAuth flow, and the words its choice carries. */
  readonly oauth?: { readonly label: string; readonly isSubscription: boolean };
  /**
   * Whether the provider carries its own endpoint.
   *
   * A provider without one reaches an account or a deployment the person has to have made already —
   * `amazon-bedrock`, `azure`, `google-vertex` and the gateways. The order the list is presented in
   * puts these last, so the common case is a row rather than a search result.
   */
  readonly carriesEndpoint: boolean;
  /** How many chat models the catalog lists for it. */
  readonly modelCount: number;
}

export function cataloguedProviderEntries(): CataloguedProvider[] {
  return builtinProviders().map((provider) => {
    const oauth = provider.auth?.oauth;
    return {
      id: provider.id,
      name: provider.name,
      acceptsApiKey: provider.auth?.apiKey !== undefined,
      ...(oauth === undefined
        ? {}
        : {
            oauth: {
              // The selector label where the provider sets one, and its display name where it does not:
              // Anthropic sets no `loginLabel`, so its choice reads `Anthropic (Claude Pro/Max)`.
              label: oauth.loginLabel ?? oauth.name,
              isSubscription: oauth.isSubscription === true,
            },
          }),
      carriesEndpoint: provider.baseUrl !== undefined,
      modelCount: provider.getModels().length,
    };
  });
}

/** The catalog entry for one provider id, or `undefined` when the catalog does not carry it. */
export function cataloguedProvider(providerId: string): CataloguedProvider | undefined {
  return cataloguedProviderEntries().find((entry) => entry.id === providerId);
}

/**
 * The model ids one provider serves, or an empty list for a provider the catalog does not carry.
 *
 * Onboarding offers these as the choice at its model step, so the list a person picks from is the
 * list a launch resolves against. A provider absent from the catalog has no models rather than an
 * error: the step only runs after the provider step accepted a name from this catalog, and a throw
 * here would turn a misordered call into a crash rather than into a refusal.
 */
export function cataloguedModels(provider: string): string[] {
  if (!cataloguedProviders().includes(provider)) return [];
  const served = getBuiltinModels(provider as Parameters<typeof getBuiltinModels>[0]);
  return served.map((entry) => entry.id);
}
/**
 * How far two names are apart, edit by edit.
 *
 * The distance is the count of single-character insertions, deletions and substitutions that turn one
 * into the other. It is not a similarity score: it is a number that can be compared, and comparing it
 * is what makes "did you mean" a computation rather than a guess.
 */
function editDistance(left: string, right: string): number {
  // Two rows rather than a matrix: only the previous row is ever read, and a forty-odd-entry catalog
  // is scanned per keystroke-worthy refusal rather than per frame.
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1);
      const insertion = current[column - 1]! + 1;
      const deletion = previous[column]! + 1;
      current[column] = Math.min(substitution, insertion, deletion);
    }
    previous = current;
  }
  return previous[right.length]!;
}

/**
 * The candidate nearest to a name the catalog does not serve, or `undefined` when none is near.
 *
 * Two signals, in this order, because they mean different things:
 *
 * - A typed name that is a **prefix** of a served name is an unfinished name, not a wrong one. Someone
 *   who types `claude-sonnet-4` when the catalog serves `claude-sonnet-4-5` has not misspelled
 *   anything; they stopped early. Edit distance gets this case wrong on purpose-built evidence: it
 *   scores `claude-sonnet-5` one edit away and `claude-sonnet-4-5` two, so the nearest neighbour it
 *   suggests is a *different, newer* model — a suggestion that reads as helpful and buys a different
 *   product.
 * - Otherwise the name is a misspelling, and distance decides. The threshold matters more than the
 *   distance: a refusal that suggests an entry two edits away helps, but one that suggests the
 *   alphabetically closest entry regardless of distance tells the reader their typing was nearly
 *   right when it was not.
 *
 * Ties are broken by the catalog's own order, which makes the answer stable across runs.
 */
function nearest(candidates: readonly string[], typed: string): string | undefined {
  const needle = typed.trim().toLowerCase();
  // Nothing to be near: an empty box is not a misspelling, and a one-character name has no room to
  // be nearly right.
  if (needle.length < 3) return undefined;

  // A prefix match is the strongest signal available, and the shortest extension is the least
  // surprising: ten served names start with `claude` and only one completes what was typed.
  const extensions = candidates.filter((candidate) => candidate.toLowerCase().startsWith(needle));
  if (extensions.length > 0) {
    return extensions.reduce((shortest, candidate) =>
      candidate.length < shortest.length ? candidate : shortest);
  }

  const limit = Math.max(1, Math.floor(needle.length / 3));
  let best: { candidate: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const distance = editDistance(needle, candidate.toLowerCase());
    if (distance > limit) continue;
    // Strictly nearer, so an earlier catalog entry wins a tie and the answer does not depend on the
    // order the caller happened to pass.
    if (best === undefined || distance < best.distance) best = { candidate, distance };
  }
  return best?.candidate;
}

/** The catalogued provider a mistyped name was reaching for, or `undefined` when none is near. */
export function nearestCataloguedProvider(typed: string): string | undefined {
  return nearest(cataloguedProviders(), typed);
}

/** The served model a mistyped name was reaching for, within one provider, or `undefined`. */
export function nearestCataloguedModel(provider: string, typed: string): string | undefined {
  return nearest(cataloguedModels(provider), typed);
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
