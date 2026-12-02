import { expect, it } from "vitest";
import { ONBOARDING_STEPS } from "../../../src/cli/onboarding.js";

it("walks seven steps, with the library second", () => {
  // `docs/onboarding.md` §Flow names seven, and `docs/onboarding.md` §The library makes the second
  // one the profile list: a run says what it will do before it asks a provider question.
  expect(ONBOARDING_STEPS).toEqual(["data-root", "library", "provider", "credential", "model", "inputs", "verify"]);
});
