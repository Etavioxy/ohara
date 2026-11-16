/**
 * Resolves Model Profiles from the host's configuration store.
 *
 * A profile is a revisioned configuration entry, not a provider name embedded in
 * a call. Resolution reads the revision the reference pins, so a configuration
 * edit does not change a running execution's model identity.
 *
 * Credential values are never part of the resolved record: the store holds a
 * reference, and the value is read at request time from protected host
 * configuration.
 */

import type { ExecutionStore } from "../storage/execution-store.js";
import type { ModelProfileRecord, ModelProfileSource } from "../pi/model-profile.js";
import { parseReference } from "../storage/reference.js";

export interface StoredProfileSourceOptions {
  store: ExecutionStore;
  /** Reads the payload a configuration row names. */
  readPayload(payloadRef: string): string | undefined;
  /**
   * Reads a profile from the configuration document.
   *
   * `docs/views/app-configuration.md` §Configuration file: "The panel edits it; the host
   * reads it. There is no second representation that could disagree with the file." A
   * profile onboarding writes to `[profiles.default]` therefore has to resolve from there,
   * or the run that follows a successful onboarding finds no profile at all.
   */
  readFromDocument?(profileId: string): ModelProfileRecord | undefined;
  /**
   * Reads a profile from the host's environment.
   *
   * A host that has not been given a configuration store entry can still be
   * configured, which is what a scenario needs: the profile is host
   * configuration either way, and the environment is the simplest place to put it
   * before there is a subcommand for writing one.
   */
  readFromEnvironment?(profileId: string): string | undefined;
}

export class StoredProfileSource implements ModelProfileSource {
  readonly #options: StoredProfileSourceOptions;

  constructor(options: StoredProfileSourceOptions) {
    this.#options = options;
  }

  /**
   * Reads the profile a reference names.
   *
   * The reference carries the revision; a reference without one resolves the
   * latest, which is what a launch that does not pin a revision asks for.
   */
  readProfile(profileRef: string): ModelProfileRecord | undefined {
    let id: string;
    let revision: string | undefined;
    try {
      const parsed = parseReference(profileRef);
      id = parsed.id;
      revision = parsed.revision;
    } catch {
      return undefined;
    }

    const row = this.#options.store.readConfiguration(id, revision);
    // A profile the store does not hold may still be configured on the host: the document
    // first, because that is the one the panel and onboarding write, then the environment,
    // which is what a scenario uses before a document exists.
    const fromDocument = row === undefined || row.kind !== "model_profile"
      ? this.#options.readFromDocument?.(id)
      : undefined;
    if (fromDocument !== undefined) return fromDocument;
    const payload =
      row === undefined || row.kind !== "model_profile"
        ? this.#options.readFromEnvironment?.(id)
        : this.#options.readPayload(row.payloadRef);
    if (payload === undefined) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return undefined;
    }
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const candidate = parsed as Partial<ModelProfileRecord>;
    if (
      typeof candidate.provider !== "string" ||
      typeof candidate.model !== "string" ||
      typeof candidate.credentialRef !== "string"
    ) {
      return undefined;
    }
    return {
      id,
      revision: row?.revision ?? revision ?? "1",
      provider: candidate.provider,
      model: candidate.model,
      settings: typeof candidate.settings === "object" && candidate.settings !== null ? candidate.settings : {},
      credentialRef: candidate.credentialRef,
      capabilities: Array.isArray(candidate.capabilities) ? candidate.capabilities : [],
    };
  }
}
