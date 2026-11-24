import { describe, expect, it } from "vitest";
import { cataloguedProviders, servesModel } from "../../../src/pi/model-catalog.js";

/**
 * Pi's own model catalog, as the host asks about it.
 *
 * `docs/pi-integration.md` §Model profile resolution: "A model name written into configuration must
 * resolve to an entry in the catalog. A name the catalog does not offer is an explicit launch failure
 * rather than a fallback to a neighbouring model: the name is the model identity the user selected,
 * and substituting it would leave 'which model did I choose' without an answer."
 */
describe("the model catalog", () => {
  it("serves the seeded profile's model", () => {
    // `docs/views/app-configuration.md` §Configuration file makes the seed a name the catalog serves a
    // condition of the default rather than a happy accident. The seed's own pin asks the runtime, which
    // is how a launch refuses; this ask is the catalog's list, so it says what Pi carries rather than
    // what the host will accept, and the two answers are allowed to differ only in causing a red seed
    // check rather than a green one here.
    expect(servesModel("anthropic", "claude-sonnet-4-5")).toBe(true);
  });

  it("does not treat a neighbouring name or a dated snapshot as the same model", () => {
    // Both are in the catalog under their own names, which is the point: "the name is the model
    // identity the user selected", so neither stands in for `claude-sonnet-4-5`.
    expect(servesModel("anthropic", "claude-sonnet-4")).toBe(false);
    expect(servesModel("anthropic", "claude-sonnet-4-5-20250929")).toBe(true);
    expect(servesModel("anthropic", "claude-sonnet-4-5-wrong")).toBe(false);
  });

  it("reports a provider the catalog does not serve", () => {
    expect(cataloguedProviders()).not.toContain("in-house");
    expect(servesModel("in-house", "house-1")).toBe(false);
  });
});
