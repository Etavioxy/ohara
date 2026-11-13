/**
 * Resolves a Model Profile reference into the concrete provider, model,
 * invocation settings and credential reference a session receives.
 *
 * Resolution reads the revision pinned by the launch, so a configuration edit
 * does not change a running execution's model identity. Credential values are
 * never part of the resolved record.
 */

export interface ModelProfileRecord {
  id: string;
  revision: string;
  provider: string;
  model: string;
  settings: Record<string, unknown>;
  credentialRef: string;
  capabilities: string[];
}

export interface ResolvedModelProfile {
  profileId: string;
  revision: string;
  provider: string;
  model: string;
  settings: Record<string, unknown>;
  credentialRef: string;
  capabilities: string[];
}

/** Reads the revision named by a profile reference. */
export interface ModelProfileSource {
  readProfile(profileRef: string): ModelProfileRecord | undefined;
}

/** Reports whether the referenced credential can still be used. */
export interface CredentialAvailability {
  isAvailable(credentialRef: string): boolean;
}

export type ProfileFailure =
  | { code: "unresolvable_reference"; profileRef: string }
  | { code: "revoked_credential"; credentialRef: string }
  | { code: "missing_capability"; capability: string; profileId: string };

export class ProfileResolutionError extends Error {
  readonly failure: ProfileFailure;

  constructor(failure: ProfileFailure) {
    super(`model profile resolution failed: ${failure.code}`);
    this.name = "ProfileResolutionError";
    this.failure = failure;
  }
}

export class ModelProfileResolver {
  readonly #source: ModelProfileSource;
  readonly #credentials: CredentialAvailability;

  constructor(source: ModelProfileSource, credentials: CredentialAvailability) {
    this.#source = source;
    this.#credentials = credentials;
  }

  /**
   * Resolves `profileRef`, failing before any session is created when the
   * reference, the credential or a required capability is unavailable.
   */
  resolve(profileRef: string, requiredCapabilities: readonly string[] = []): ResolvedModelProfile {
    const record = this.#source.readProfile(profileRef);
    if (record === undefined) {
      throw new ProfileResolutionError({ code: "unresolvable_reference", profileRef });
    }
    if (!this.#credentials.isAvailable(record.credentialRef)) {
      throw new ProfileResolutionError({ code: "revoked_credential", credentialRef: record.credentialRef });
    }
    for (const capability of requiredCapabilities) {
      if (!record.capabilities.includes(capability)) {
        throw new ProfileResolutionError({
          code: "missing_capability",
          capability,
          profileId: record.id,
        });
      }
    }
    return {
      profileId: record.id,
      revision: record.revision,
      provider: record.provider,
      model: record.model,
      settings: { ...record.settings },
      credentialRef: record.credentialRef,
      capabilities: [...record.capabilities],
    };
  }
}
