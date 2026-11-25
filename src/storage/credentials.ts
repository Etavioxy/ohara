/**
 * The host's private credential store.
 *
 * `docs/onboarding.md` §Credential: "The store is `<data root>/secrets/`, one file per credential
 * reference, mode `0600`. The configuration file holds the reference, never the value." `docs/storage.md`
 * adds the precedence: "An environment variable of the derived name is read as an override for
 * automation, and the stored file wins when both exist."
 *
 * The precedence is the whole reason this module is not a two-line wrapper around `process.env`: a
 * credential the user chose during onboarding must not be silently replaced by a variable that happened to
 * be exported in the shell that started the host. Reading the environment first would make the user's
 * choice the weaker of the two.
 *
 * The file name is derived from the reference rather than from the credential, so a directory listing
 * names providers and never values.
 *
 * Two shapes are stored, because a provider offers one of two:
 *
 * - a **key**, which is one opaque string, and it is written as that string;
 * - an **OAuth credential**, which is a refresh token, an access token and an expiry, and it is written as
 *   JSON. Storing only the access token would throw away the refresh token the library needs to renew it,
 *   so the session would stop working at the first expiry with nothing on disk to recover from.
 *
 * A file that is not JSON is read as a key, which is what every credential written before OAuth existed
 * is, and what a `printf` into `secrets/` still produces.
 */

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The reference kind this store accepts, spelled as the contract spells it. */
const CREDENTIAL_PREFIX = "ohara://credential/";

/** An opaque key, as a provider that takes one expects it. */
export interface ApiKeyCredentialValue {
  readonly type: "api_key";
  readonly key: string;
}

/**
 * The refresh token, the access token and the moment the access token stops being usable.
 *
 * The field names are the library's, because the library writes and reads this document: a second spelling
 * would need a translation layer whose only job is to be wrong once.
 */
export interface OAuthCredentialValue {
  readonly type: "oauth";
  readonly refresh: string;
  readonly access: string;
  /** Epoch milliseconds. */
  readonly expires: number;
  /** Provider-specific fields the flow returned, kept verbatim so a refresh does not lose them. */
  readonly [key: string]: unknown;
}

export type StoredCredential = ApiKeyCredentialValue | OAuthCredentialValue;

/**
 * The environment variable a credential reference names.
 *
 * `ohara://credential/anthropic` reads `OHARA_SECRET_ANTHROPIC`. The reference's own `credential` segment
 * is dropped: it names the kind of thing being referenced, and repeating it would ask for
 * `OHARA_SECRET_CREDENTIAL_ANTHROPIC`.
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
 * The name is the reference's last segment with everything outside `[A-Za-z0-9._-]` folded to `-`. A
 * reference carrying a path separator or a `..` would otherwise choose its own directory, so the reference
 * is validated before the name is derived rather than after.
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

/** The provider id a credential reference names, which is the key the library stores credentials under. */
export function credentialProviderId(credentialRef: string): string {
  return credentialFileName(credentialRef).slice(0, -".secret".length);
}

/**
 * Reads a stored document as a credential.
 *
 * A document that does not parse is a key. That is not a fallback but the original format: every
 * credential this store wrote before OAuth existed is a bare string, and a bare string is a key.
 */
export function credentialOfDocument(text: string): StoredCredential | undefined {
  if (text.length === 0) return undefined;
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed["type"] === "oauth" && typeof parsed["access"] === "string" && typeof parsed["refresh"] === "string") {
        return {
          ...parsed,
          type: "oauth",
          refresh: parsed["refresh"],
          access: parsed["access"],
          expires: typeof parsed["expires"] === "number" ? parsed["expires"] : 0,
        };
      }
      if (parsed["type"] === "api_key" && typeof parsed["key"] === "string") {
        return { type: "api_key", key: parsed["key"] };
      }
    } catch {
      // A key that happens to begin with `{` is still a key. Refusing it here would make a credential the
      // provider issued unreadable because of its first character.
    }
  }
  return { type: "api_key", key: text };
}

/** The document one credential is written as: JSON for OAuth, the bare value for a key. */
export function documentOfCredential(credential: StoredCredential): string {
  if (credential.type === "api_key") return credential.key;
  const { type: _type, ...rest } = credential;
  return JSON.stringify({ type: "oauth", ...rest });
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
   * The file is written with mode `0600` at creation and then re-chmod'ed, because a write to an existing
   * file keeps that file's mode: a store that only passed the mode to `writeFile` would leave a credential
   * that was once world-readable world-readable.
   */
  async write(credentialRef: string, credential: string | StoredCredential): Promise<void> {
    const path = join(this.#directory, credentialFileName(credentialRef));
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const document = typeof credential === "string" ? credential : documentOfCredential(credential);
    await writeFile(path, document, { mode: 0o600 });
    await chmod(path, 0o600);
  }

  /** The stored credential, typed, preferring the store over the environment. */
  read(credentialRef: string, environment: Record<string, string | undefined>): StoredCredential | undefined {
    const stored = this.#readStored(credentialRef);
    if (stored !== undefined) return stored;
    const fromEnvironment = environment[credentialVariable(credentialRef)];
    return fromEnvironment === undefined || fromEnvironment.length === 0
      ? undefined
      : { type: "api_key", key: fromEnvironment };
  }

  /**
   * Reads the credential for a reference as the string a request carries.
   *
   * For a key that is the key. For an OAuth credential it is the access token, which is what a bearer
   * header holds; renewing it is the runtime's job, and the runtime does that from the store rather than
   * from this string (see `credentialStoreOf`).
   *
   * `undefined` rather than `""`: a host that turned an absent credential into an empty one would create a
   * session with no key and learn the difference from the provider's error instead of refusing before the
   * session exists.
   */
  resolve(credentialRef: string, environment: Record<string, string | undefined>): string | undefined {
    const credential = this.read(credentialRef, environment);
    if (credential === undefined) return undefined;
    return credential.type === "api_key" ? credential.key : credential.access;
  }

  /** Reports availability without reading the value into the caller's hands. */
  isAvailable(credentialRef: string, environment: Record<string, string | undefined>): boolean {
    return this.read(credentialRef, environment) !== undefined;
  }

  /**
   * The synchronous read `resolve` is built on.
   *
   * `ModelProfileResolver` decides availability before a session exists, and that decision is taken on a
   * synchronous path; an asynchronous store would push the question into every caller. The file is one
   * small credential read once per resolution, so the blocking read is the cheaper of the two mistakes.
   */
  #readStored(credentialRef: string): StoredCredential | undefined {
    let path: string;
    try {
      path = join(this.#directory, credentialFileName(credentialRef));
    } catch {
      // An invalid reference has no stored credential; refusing here as well would make a read throw where
      // the contract only says it is unavailable.
      return undefined;
    }
    try {
      return credentialOfDocument(readFileSync(path, "utf8"));
    } catch {
      return undefined;
    }
  }
}
