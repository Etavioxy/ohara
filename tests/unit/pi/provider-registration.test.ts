import { describe, expect, it } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { providerConfigurationOf, providerRegistrationOf, registerProviderWith } from "../../../src/pi/provider-configuration.js";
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

  it("reports a declaration the runtime will not compose, naming the variable", async () => {
    // The reader accepts this: it parses, and every field it names has the right type. Pi then refuses
    // to build a provider out of it because a chat model needs an `api`. Registering unchecked threw Pi's
    // own sentence with no code, which the CLI classified as an unavailable host — "retry" for a launch
    // that cannot succeed.
    const resolution = providerRegistrationOf("in-house", {
      OHARA_PROVIDER_IN_HOUSE: JSON.stringify({ models: [{ id: "house-1", name: "house-1" }] }),
    });
    expect(resolution.ok).toBe(true);

    if (!resolution.ok) throw new Error("the reader refused a declaration this check needs it to accept");
    // Pi's own runtime, not a double restating its message: the wording quoted below is what Pi says, and
    // a double would keep the check green after Pi changed it.
    const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
    const attempt = (): unknown => registerProviderWith(runtime, "in-house", resolution.config, "key");

    let failure: (Error & { code?: string }) | undefined;
    try {
      attempt();
    } catch (error) {
      failure = error as Error & { code?: string };
    }
    // The code is what the CLI classifies by; the variable is what the operator edits; Pi's reason
    // travels with it, because "no api specified" is what says which line to add.
    expect(failure?.code).toBe("provider_declaration_unusable");
    expect(failure?.message).toContain("OHARA_PROVIDER_IN_HOUSE");
    expect(failure?.message).toContain('no "api" specified');
  });
});
