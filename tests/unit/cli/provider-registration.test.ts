import { describe, expect, it } from "vitest";
import { providerConfigurationOf, providerRegistrationOf } from "../../../src/cli/provider-configuration.js";
import { cataloguedProviders } from "../../../src/pi/model-catalog.js";

/**
 * What the host registers for a provider before opening a session.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A built-in provider resolves without any
 * extra declaration: when `provider` names an entry in Pi's own catalog, the host resolves the model
 * by that name and supplies only the value taken from the credential reference. A custom provider
 * needs a provider configuration on the host side..."
 *
 * So the absence of an `OHARA_PROVIDER_*` declaration means two different things depending on the
 * provider: for a built-in one it is the ordinary case, and for a custom one it is a provider this
 * host cannot open a session on. Reading both as the second is what made `onboard
 * --non-interactive` refuse every built-in provider, including the one the seeded configuration
 * names — so the source of a registration is part of its answer, not a detail the caller re-derives.
 */
describe("registering a provider", () => {
  it("takes the host's declaration when there is one", () => {
    const declared = { baseUrl: "https://example.invalid/v1", api: "openai-completions" };
    expect(providerRegistrationOf("stub", { OHARA_PROVIDER_STUB: JSON.stringify(declared) }))
      .toEqual({ source: "declared", config: declared });
  });

  it("registers a built-in provider with no declaration, adding only the credential", () => {
    // The empty config is the point: the runtime keeps the catalog's own base URL and api shape, and
    // the caller spreads the credential over it. A host that required a declaration here would refuse
    // the providers Pi itself serves.
    expect(cataloguedProviders()).toContain("anthropic");
    expect(providerConfigurationOf("anthropic", {})).toBeUndefined();
    expect(providerRegistrationOf("anthropic", {})).toEqual({ source: "catalogued", config: {} });
  });

  it("refuses a custom provider that is not declared", () => {
    // A provider the catalog does not serve and the host was not given is one no session can open on,
    // and answering with an empty config would register a provider with neither an endpoint nor a
    // request shape.
    expect(providerRegistrationOf("in-house", {})).toBeUndefined();
  });

  it("refuses a declaration that does not parse rather than falling back to the built-in", () => {
    // The declaration is the host's own statement. A broken one is reported by being absent, and
    // falling back to the catalog entry would open a session against a provider the operator meant to
    // point somewhere else.
    expect(providerRegistrationOf("anthropic", { OHARA_PROVIDER_ANTHROPIC: "not json" })).toBeUndefined();
  });

  it("says which source a registration came from", () => {
    // The repository is a provider's own validated declaration; the catalog entry is the runtime's and
    // carries nothing the host wrote. A caller that could not tell them apart would report an operator
    // statement it does not have.
    const declared = providerRegistrationOf("stub", { OHARA_PROVIDER_STUB: '{"api":"openai-completions"}' });
    const catalogued = providerRegistrationOf("anthropic", {});

    expect(declared?.source).toBe("declared");
    expect(catalogued?.source).toBe("catalogued");
  });
});
