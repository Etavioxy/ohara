import { describe, expect, it } from "vitest";
import {
  cataloguedProviders, providerConfigurationOf, providerRegistrationOf,
} from "../../../src/cli/provider-configuration.js";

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
 * names.
 */
describe("registering a provider", () => {
  it("takes the host's declaration when there is one", () => {
    const declared = { baseUrl: "https://example.invalid/v1", api: "openai-completions" };
    expect(providerRegistrationOf("stub", { OHARA_PROVIDER_STUB: JSON.stringify(declared) }, ["anthropic"]))
      .toEqual(declared);
  });

  it("registers a built-in provider with no declaration, adding only the credential", () => {
    // The empty object is the point: the runtime keeps the catalog's own base URL and api shape, and
    // the caller spreads the credential over it. A host that required a declaration here would refuse
    // the providers Pi itself serves.
    expect(cataloguedProviders()).toContain("anthropic");
    expect(providerConfigurationOf("anthropic", {})).toBeUndefined();
    expect(providerRegistrationOf("anthropic", {}, cataloguedProviders())).toEqual({});
  });

  it("refuses a custom provider that is not declared", () => {
    // A provider the catalog does not serve and the host was not given is one no session can open on,
    // and answering `{}` would register a provider with neither an endpoint nor a request shape.
    expect(providerRegistrationOf("in-house", {}, cataloguedProviders())).toBeUndefined();
  });

  it("refuses a declaration that does not parse rather than falling back to the built-in", () => {
    // The declaration is the host's own statement. A broken one is reported by being absent, and
    // falling back to the catalog entry would open a session against a provider the operator meant to
    // point somewhere else.
    expect(providerRegistrationOf("anthropic", { OHARA_PROVIDER_ANTHROPIC: "not json" }, cataloguedProviders()))
      .toBeUndefined();
  });
});
