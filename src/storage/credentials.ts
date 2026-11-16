/**
 * The host's private credential store.
 *
 * `docs/onboarding.md` §Credential: "The store is `<data root>/secrets/`, one file
 * per credential reference, mode `0600`. The configuration file holds the
 * reference, never the value." `docs/storage.md` adds the precedence: "An
 * environment variable of the derived name is read as an override for automation,
 * and the stored file wins when both exist."
 *
 * The precedence is the whole reason this module is not a two-line wrapper around
 * `process.env`: a credential the user chose during onboarding must not be
 * silently replaced by a variable that happened to be exported in the shell that
 * started the host. Reading the environment first would make the user's choice the
 * weaker of the two.
 *
 * The file name is derived from the reference rather than from the credential, so
 * a directory listing names providers and never values.
 */

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The reference kind this store accepts, spelled as the contract spells it. */
const CREDENTIAL_PREFIX = "ohara://credential/";

/**
 * The environment variable a credential reference names.
 *
 * `ohara://credential/anthropic` reads `OHARA_SECRET_ANTHROPIC`. The reference's
 * own `credential` segment is dropped: it names the kind of thing being
 * referenced, and repeating it would ask for `OHARA_SECRET_CREDENTIAL_ANTHROPIC`.
 */
export function credentialVariable(credentialRef: string): string {
  const name = credentialRef
    .replace(/^ohara:\/\//, "")
    .replace(/^credential\//, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
  return `OHARA_SECRET_${name}`;
}

/**
 * The file one reference is stored in.
 *
 * The name is the reference's last segment with everything outside `[A-Za-z0-9._-]`
 * folded to `-`. A reference carrying a path separator or a `..` would otherwise
 * choose its own directory, so the reference is validated before the name is
 * derived rather than after.
 */
export function credentialFileName(credentialRef: string): string {
  if (!credentialRef.startsWith(CREDENTIAL_PREFIX)) {
    throw new Error(`credential_reference_invalid: ${credentialRef}`);
  }
  const name = credentialRef.slice(CREDENTIAL_PREFIX.length);
  if (name.length === 0 || !/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    throw new Error(`credential_reference_invalid: ${credentialRef}`);
  }
  return `${name}.secret`;
}

export class CredentialStore {
  readonly #directory: string;

  constructor(dataRoot: string) {
    this.#directory = join(dataRoot, "secrets");
  }

  /** The directory the store writes into, for a caller that has to exclude it. */
  get directory(): string {
    return this.#directory;
  }

  /**
   * Stores one credential.
   *
   * The file is written with mode `0600` at creation and then re-chmod'ed, because
   * a write to an existing file keeps that file's mode: a store that only passed
   * the mode to `writeFile` would leave a credential that was once world-readable
   * world-readable.
   */
  async write(credentialRef: string, credential: string): Promise<void> {
    const path = join(this.#directory, credentialFileName(credentialRef));
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    await writeFile(path, credential, { mode: 0o600 });
    await chmod(path, 0o600);
  }

  /**
   * Reads the credential for a reference, preferring the store over the
   * environment.
   *
   * `undefined` rather than `""`: a host that turned an absent credential into an
   * empty one would create a session with no key and learn the difference from the
   * provider's error instead of refusing before the session exists.
   */
  resolve(credentialRef: string, environment: Record<string, string | undefined>): string | undefined {
    const stored = this.#readStored(credentialRef);
    if (stored !== undefined) return stored;
    const fromEnvironment = environment[credentialVariable(credentialRef)];
    return fromEnvironment === undefined || fromEnvironment.length === 0 ? undefined : fromEnvironment;
  }

  /** Reports availability without reading the value into the caller's hands. */
  isAvailable(credentialRef: string, environment: Record<string, string | undefined>): boolean {
    return this.resolve(credentialRef, environment) !== undefined;
  }

  /**
   * The synchronous read `resolve` is built on.
   *
   * `ModelProfileResolver` decides availability before a session exists, and that
   * decision is taken on a synchronous path; an asynchronous store would push the
   * question into every caller. The file is one small credential read once per
   * resolution, so the blocking read is the cheaper of the two mistakes.
   */
  #readStored(credentialRef: string): string | undefined {
    let path: string;
    try {
      path = join(this.#directory, credentialFileName(credentialRef));
    } catch {
      // An invalid reference has no stored credential; refusing here as well would
      // make a read throw where the contract only says it is unavailable.
      return undefined;
    }
    try {
      const value = readFileSync(path, "utf8");
      return value.length === 0 ? undefined : value;
    } catch {
      return undefined;
    }
  }
}
