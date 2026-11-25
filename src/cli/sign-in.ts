/**
 * Browser sign-in, driven by the provider's own flow.
 *
 * `docs/onboarding.md` §Credential: "**Browser sign-in** runs the provider's own flow through
 * `Models.login`. The flow asks what it needs and tells the command what to open; the command does not
 * construct an authorization URL, because a URL assembled from a guess is a URL that leads nowhere."
 *
 * That sentence is the whole reason this module exists instead of the two-line call it wraps. Two things
 * had gone wrong by constructing the URL and the listener here:
 *
 * - **The URL.** A table of two known pages with `https://<provider>.example/oauth/authorize` as the
 *   fallback sent nine providers that *do* support OAuth to a hostname that does not exist, and would have
 *   sent the other thirty-four to it too if they had been offered the choice. The flow knows its own page;
 *   it says so in an `auth_url` event.
 * - **The listener.** The flow starts its own callback server and passes its own `redirect_uri` to the
 *   provider, so a second listener in this repository was not a security boundary, it was a second thing
 *   to keep correct. The `state` it validated was the flow's, not ours.
 *
 * What is left here is the translation: prompt the person, show them what the flow says to open, and let
 * the flow do the exchanging. The credential the flow returns has already been written to
 * `<data root>/secrets/` by the time this resolves, because `Models.login` persists through the store it
 * was given.
 */

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { providerRegistrationOf } from "../pi/provider-configuration.js";
import { piCredentialStoreOf } from "../pi/credential-store.js";
import { hostIdentity } from "../host/host-identity.js";

/** What the person is asked, and what they are told, as the flow runs. */
export type SignInDriver = AuthInteraction;

export type SignInOutcome =
  | { ok: true }
  | { ok: false; code: string; message: string };

export interface SignInOptions {
  /** The data root whose `secrets/` the flow writes into. */
  dataRoot: string;
  /** Read for a provider the operator declared; the flow still runs on the catalog's own entry. */
  environment: Record<string, string | undefined>;
  driver: SignInDriver;
}

/**
 * Runs the provider's OAuth flow for `providerId` and reports whether a credential now exists.
 *
 * The declaration is consulted first, because a provider that offers no OAuth flow must be refused with a
 * sentence about the provider rather than with the library's error about a missing method: the person did
 * not ask for the wrong thing, this command offered them a choice the provider does not have.
 */
export async function signInWith(providerId: string, options: SignInOptions): Promise<SignInOutcome> {
  const runtime = await ModelRuntime.create({
    modelsPath: null,
    refreshOnCreate: false,
    credentials: piCredentialStoreOf(options.dataRoot),
  });
  const provider = runtime.getProvider(providerId);
  if (provider === undefined) {
    return { ok: false, code: "provider_not_catalogued", message: `The host does not know the provider ${providerId}.` };
  }
  if (provider.auth.oauth === undefined) {
    return {
      ok: false,
      code: "provider_has_no_sign_in",
      message: provider.name === providerId
        ? `${providerId} has no sign-in page; it takes an API key.`
        : `${provider.name} has no sign-in page; it takes an API key.`,
    };
  }
  // A provider the operator declared is registered before the flow runs, so the flow's own requests go to
  // the endpoint the declaration named rather than to the catalog's default.
  const registration = providerRegistrationOf(providerId, options.environment);
  if (registration.ok && registration.source === "declared") {
    runtime.registerProvider(providerId, registration.config);
  }

  try {
    await runtime.login(providerId, "oauth", options.driver, {
      // The stable id of this installation, which a flow may send to the provider so that a second sign-in
      // from the same machine is recognisable as the same client. It is the same file the host publishes as
      // its identity, so the two cannot disagree.
      getDeviceId: () => hostIdentity(options.dataRoot),
    });
    return { ok: true };
  } catch (error) {
    // The flow's own words. A user who saw "the sign-in failed" when the provider said "invalid_grant" would
    // look at this command instead of at their account.
    const message = error instanceof Error ? error.message : String(error);
    const [first, ...rest] = message.split(":");
    return { ok: false, code: (first ?? "sign_in_failed").trim(), message: (rest.join(":") || message).trim() };
  }
}

/**
 * The words one event is shown as, so the command and the checks agree on what the person reads.
 *
 * Only the two events that ask the person to do something produce a line. `progress` is a heartbeat from a
 * flow that is waiting on something the person cannot hurry, and printing it would fill the terminal with
 * lines that say the same thing as the one before them.
 */
export function eventText(event: AuthEvent): string | undefined {
  switch (event.type) {
    case "info":
      return event.message;
    case "auth_url":
      // The one thing to do next, on its own line, because it is a URL to open rather than a sentence to
      // read: a wrapped or quoted URL is a URL that will not open.
      return event.instructions === undefined
        ? `Open this page to sign in:\n  ${event.url}`
        : `${event.instructions}\n  ${event.url}`;
    case "device_code":
      return `Open ${event.verificationUri} and enter the code ${event.userCode}`;
    case "progress":
      return undefined;
  }
}
