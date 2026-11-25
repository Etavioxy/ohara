import { describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { cataloguedProviders } from "../../../src/pi/model-catalog.js";
import { verificationTargetOf } from "../../../src/pi/provider-target.js";

/**
 * The provider a verification call is sent to.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A built-in provider resolves without any extra
 * declaration: when `provider` names an entry in Pi's own catalog, the host resolves the model by that
 * name and supplies only the value taken from the credential reference. A custom provider needs a
 * provider configuration on the host side..."
 *
 * This is the step onboarding's verification takes before it sends anything, so a refusal here is the
 * `provider_not_configured` a user meets. Onboarding's report reads the text before the first colon as
 * the error code (`src/cli/onboarding.ts`), which is why each refusal states one.
 */
describe("the target of an onboarding verification", () => {
  it("resolves a built-in provider with no declaration in the environment", async () => {
    // The environment is the one a fresh machine has: nothing named `OHARA_PROVIDER_*`.
    expect(cataloguedProviders()).toContain("anthropic");

    const target = await verificationTargetOf(
      { provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-probe" },
      {},
    );

    // The model is the one the configuration chose, not a neighbouring model picked on its behalf.
    expect(target.model.id).toBe("claude-sonnet-4-5");
    expect(target.model.provider).toBe("anthropic");
  });

  it("registers the provider it resolved before asking for the model", async () => {
    // Every refusal case below passes for an implementation that registers nothing: Pi's catalog serves a
    // built-in provider unaided. What the registration adds is the host's own configuration and the
    // credential, so a verification that skipped it would send the completion from the runtime's
    // defaults — and the recorded error would then be about a call the host did not configure.
    const registered: { provider: string; config: Record<string, unknown> }[] = [];
    const spy = vi.spyOn(ModelRuntime.prototype, "registerProvider").mockImplementation(
      function (this: unknown, provider: string, config: Record<string, unknown>) {
        registered.push({ provider, config });
      } as never,
    );
    try {
      await verificationTargetOf(
        { provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-probe" },
        {},
      );
    } finally {
      spy.mockRestore();
    }

    expect(registered).toHaveLength(1);
    expect(registered[0]?.provider).toBe("anthropic");
    // The credential is what a registration adds to the catalog entry.
    expect(registered[0]?.config["apiKey"]).toBe("sk-probe");
  });

  it("refuses a custom provider the host was not told about, as a code", async () => {
    // The other half of the same rule: a provider the catalog does not serve needs a declaration, and
    // its absence is the launch failure rather than a registration with no endpoint. The failure is
    // reported as a code onboarding can pass on, and names the provider rather than the variable.
    const failure = await verificationTargetOf(
      { provider: "in-house", model: "house-1", credential: "sk-probe" },
      {},
    ).then(() => undefined, (error: unknown) => error as Error);

    expect(failure?.message.split(":")[0]).toBe("provider_not_configured");
    expect(failure?.message).toContain("in-house");
    expect(failure?.message).toContain("not configured on this host");
  });

  it("names the variable to fix when a declaration does not read", async () => {
    // A declaration that is present and unreadable is a different fact from an absent one, and the
    // reader needs the variable name: `docs/views/app-configuration.md` §Credentials and permissions
    // has it reported as a configuration error rather than ignored in favor of the catalog entry.
    const failure = await verificationTargetOf(
      { provider: "anthropic", model: "claude-sonnet-4-5", credential: "sk-probe" },
      { OHARA_PROVIDER_ANTHROPIC: "not json" },
    ).then(() => undefined, (error: unknown) => error as Error);

    expect(failure?.message.split(":")[0]).toBe("provider_not_configured");
    expect(failure?.message).toContain("OHARA_PROVIDER_ANTHROPIC");
  });

  it("refuses a model name the provider does not serve, as a verification that could not be sent", async () => {
    // `docs/onboarding.md` §Verification defines the recorded error as "the provider's own error", and
    // no provider was reached here: the name did not resolve, so no completion could go out. A caller
    // that read this as the launch's `model_unavailable` would retry the same launch.
    const failure = await verificationTargetOf(
      { provider: "anthropic", model: "claude-nonesuch-9", credential: "sk-probe" },
      {},
    ).then(() => undefined, (error: unknown) => error as Error);

    expect(failure?.message.split(":")[0]).toBe("verification_unavailable");
    expect(failure?.message).toContain("claude-nonesuch-9");
    expect(failure?.message).toContain("is not served by anthropic");
    expect(failure?.message).toContain("no completion could be sent");
  });
});
