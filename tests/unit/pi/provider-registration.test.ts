import { describe, expect, it } from "vitest";
import { providerConfigurationOf, providerRegistrationOf } from "../../../src/pi/provider-configuration.js";
import { cataloguedProviders } from "../../../src/pi/model-catalog.js";

/**
 * What the host registers for a provider before opening a session.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A built-in provider resolves without any
 * extra declaration: when `provider` names an entry in Pi's own catalog, the host resolves the model
 * by that name and supplies only the value taken from the credential reference. A custom provider
 * needs a provider configuration on the host side..."
 *
 * The absence of an `OHARA_PROVIDER_*` declaration therefore means two different things depending on
 * the provider, and a declaration that is present and unreadable means a third — `docs/views/
 * app-configuration.md` §Credentials and permissions has a broken declaration reported as a
 * configuration error rather than ignored in favor of the catalog entry. Three answers, so the
 * resolution says which one it is instead of leaving a caller to compare a config against `{}`.
 */
describe("registering a provider", () => {
  it("takes the host's declaration when there is one", () => {
    const declared = { baseUrl: "https://example.invalid/v1", api: "openai-completions" };
    expect(providerRegistrationOf("stub", { OHARA_PROVIDER_STUB: JSON.stringify(declared) }))
      .toEqual({ ok: true, provider: "stub", config: declared, source: "declared" });
  });

  it("registers a built-in provider with no declaration, adding only the credential", () => {
    // The empty config is the point: the runtime keeps the catalog's own base URL and api shape, and
    // the caller spreads the credential over it. A host that required a declaration here would refuse
    // the providers Pi itself serves.
    expect(cataloguedProviders()).toContain("anthropic");
    expect(providerConfigurationOf("anthropic", {})).toBeUndefined();
    expect(providerRegistrationOf("anthropic", {})).toEqual({ ok: true, provider: "anthropic", config: {}, source: "catalogued" });
  });

  it("reports a custom provider that is not declared as unknown, not as unreadable", () => {
    // A provider the catalog does not serve and the host was not given is one no session can open on,
    // and there is no variable to fix: reporting it as an unreadable declaration would send the reader
    // looking for a value they never wrote.
    expect(providerRegistrationOf("in-house", {}))
      .toEqual({ ok: false, provider: "in-house", refusal: { source: "unknown-provider" } });
  });

  it("reports a declaration that does not parse as the variable to fix", () => {
    // The declaration is the host's own statement about where that provider points, so a broken one is
    // reported by name rather than replaced by the catalog entry.
    expect(providerRegistrationOf("anthropic", { OHARA_PROVIDER_ANTHROPIC: "not json" }))
      .toEqual({ ok: false, provider: "anthropic", refusal: { source: "unreadable-declaration", variable: "OHARA_PROVIDER_ANTHROPIC" } });
  });

  it("keeps a catalogued registration apart from one the host declared", () => {
    // Both answer with a `ProviderConfig`, and an empty one is a real answer on each side. The source is
    // what tells them apart, and it decides which model list the host consults: a declared `models`
    // list replaces the catalog's for that provider.
    expect(providerRegistrationOf("stub", { OHARA_PROVIDER_STUB: "{}" }))
      .toEqual({ ok: true, provider: "stub", config: {}, source: "declared" });
    expect(providerRegistrationOf("anthropic", {})).toEqual({ ok: true, provider: "anthropic", config: {}, source: "catalogued" });
  });
});
