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
import { providerRegistrationOf, providerVariable, refusalErrorOf } from "./provider-configuration.js";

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
  //
  // Pi's own refusal is reported as the host misconfiguration it is, naming the variable: the reader
  // accepted this declaration, so the fault is what the operator wrote, and Pi's message alone ("no
  // \"api\" specified") does not say which variable to edit. Onboarding splits its report at the first
  // colon to recover a code, so the sentence starts with one rather than with Pi's prose.
  try {
    runtime.registerProvider(profile.provider, { ...resolution.config, apiKey: profile.credential });
  } catch (error) {
    const variable = providerVariable(profile.provider);
    throw Object.assign(
      new Error(
        `provider_not_configured: ${variable} is set but does not read as a provider configuration: `
        + (error instanceof Error ? error.message : String(error)),
      ),
      { code: "provider_not_configured" },
    );
  }
  const model = runtime.getModel(profile.provider, profile.model);
  if (model === undefined) {
    // A different fact from the launch's `model_unavailable`, and a different code. `docs/onboarding.md`
    // §Verification defines this report as "the provider's own error"; no provider spoke here, so the
    // honest report is that the verification could not be attempted and which name to change. A caller
    // that read `model_unavailable` would treat it as a launch refusal and try the same launch again.
    throw Object.assign(
      new Error(
        `verification_unavailable: ${profile.model} is not served by ${profile.provider}, so no `
        + "completion could be sent",
      ),
      { code: "verification_unavailable" },
    );
  }
  return { runtime, model };
}
