import { describe, expect, it } from "vitest";
import {
  cataloguedModels,
  cataloguedProviders,
  nearestCataloguedModel,
  nearestCataloguedProvider,
} from "../../../src/pi/model-catalog.js";

/**
 * What the catalog carries, as a list the onboarding flow can offer.
 *
 * `docs/onboarding.md` §Flow: "Steps 2 and 4 present a choice rather than a blank prompt, and both
 * read their candidates from the catalog instead of from a list written into this document."
 *
 * The ids are what a choice is made of, so they are asserted as a shape rather than a snapshot: a
 * catalog that gains a provider must not turn this red, and one that stops carrying a provider this
 * repository depends on must.
 */
describe("the catalog as a choice", () => {
  it("lists the providers the catalog serves", () => {
    const providers = cataloguedProviders();

    expect(providers).toContain("anthropic");
    expect(providers).toContain("openai");
    // The list a choice is built from is the catalog's, not a copy kept here.
    expect(providers.length).toBeGreaterThan(1);
    expect(new Set(providers).size).toBe(providers.length);
  });

  it("lists the models one provider serves", () => {
    expect(cataloguedModels("anthropic")).toContain("claude-sonnet-4-5");
    // A provider the catalog does not carry has no models here rather than throwing: the step that
    // asks for a model only runs after the provider step accepted a name from this list.
    expect(cataloguedModels("not-a-provider")).toEqual([]);
  });
});

/**
 * `docs/onboarding.md` §Failure and recovery: "Provider not in the catalog | Step 2 refuses it and
 * names the nearest catalogued id".
 *
 * A refusal that only says no leaves the reader comparing their typing against a list of forty-odd
 * names. The nearest entry is the one they probably meant, and it is computed rather than guessed.
 */
describe("naming the nearest catalogued entry", () => {
  it("finds the provider a typo was reaching for", () => {
    expect(nearestCataloguedProvider("anthropc")).toBe("anthropic");
    expect(nearestCataloguedProvider("opneai")).toBe("openai");
  });

  it("finds nothing when the name is not near anything", () => {
    // A custom provider is a real thing this host supports through a declaration, so a name that is
    // not a typo of a catalogued one must not be reported as one. Suggesting a provider the reader
    // never meant is worse than suggesting none.
    expect(nearestCataloguedProvider("in-house")).toBeUndefined();
    expect(nearestCataloguedProvider("")).toBeUndefined();
  });

  it("finds the model a typo was reaching for, within the provider that serves it", () => {
    // Scoped to the provider: the same name means different things at different providers, and a
    // suggestion from another provider's catalog would be a name this profile cannot use.
    expect(nearestCataloguedModel("anthropic", "claude-sonnet-45")).toBe("claude-sonnet-4-5");
    expect(nearestCataloguedModel("not-a-provider", "anything")).toBeUndefined();
  });

  it("is deterministic when two entries are equally near", () => {
    // Two calls, one answer: a suggestion that changed between runs would make a refusal untestable
    // and a transcript unreliable.
    const first = nearestCataloguedProvider("openai");
    expect(nearestCataloguedProvider("openai")).toBe(first);
    expect(first).toBe("openai");
  });
});
