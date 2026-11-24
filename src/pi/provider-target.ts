/**
 * The model an onboarding verification call is sent to.
 *
 * Onboarding is not finished when the prompts end; `docs/onboarding.md` has it finished when "a real
 * completion succeeds", and the run's verification is "one real completion on the chosen model". That
 * completion needs a provider registration and a model the provider serves, and both are decided here
 * rather than inside the command's closure, so a check can exercise the decision without a network
 * call and without standing in for the completion itself.
 */

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { providerRegistrationOf, refusalErrorOf } from "./provider-configuration.js";

/** What a verification call needs, resolved before anything is sent. */
export interface VerificationTarget {
  runtime: ModelRuntime;
  /** The model the provider serves, by the name the configuration chose. */
  model: NonNullable<ReturnType<ModelRuntime["getModel"]>>;
}

/**
 * Registers `provider` and resolves `model` on it, or throws the failure onboarding reports.
 *
 * `docs/pi-integration.md` §Model profile resolution gives the two refusals this can reach: a
 * provider the host cannot register ("A custom provider needs a provider configuration on the host
 * side"), and a name the catalog does not offer ("an explicit launch failure rather than a fallback
 * to a neighbouring model").
 *
 * A built-in provider is registered with no declaration of its own, which is the case that used to
 * fail: the gate asked for a declaration that a built-in provider never needs.
 */
export async function verificationTargetOf(
  profile: { provider: string; model: string; credential: string },
  environment: Record<string, string | undefined>,
): Promise<VerificationTarget> {
  const resolution = providerRegistrationOf(profile.provider, environment);
  if (!resolution.ok) {
    // The sentence comes from the one place that turns a refusal into one: this and the session port
    // both report a refusal, and two copies of the wording would drift. Onboarding's report takes the
    // text before the first colon as the code, which is why the sentence starts with one.
    throw refusalErrorOf(resolution.provider, resolution.refusal);
  }
  const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
  // The credential is spread over the registration rather than replacing it: a catalogued
  // registration carries no configuration, so only the value is added and the runtime's own endpoint
  // and request shape stay in place.
  runtime.registerProvider(profile.provider, { ...resolution.config, apiKey: profile.credential });
  const model = runtime.getModel(profile.provider, profile.model);
  if (model === undefined) {
    // The same sentence and the same code the session port throws for this fact, because a caller
    // classifies by code and onboarding reads the text before the first colon.
    throw Object.assign(
      new Error(`model_unavailable: ${profile.model} is not served by ${profile.provider}`),
      { code: "model_unavailable" },
    );
  }
  return { runtime, model };
}
