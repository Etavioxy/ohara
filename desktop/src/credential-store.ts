/**
 * Storing a host credential, with the no-plaintext rule enforced in one place.
 *
 * `docs/desktop-app.md` §Credentials: "Credential values are stored through the operating system
 * keychain or Electron `safeStorage`. When neither is available, the application reports that
 * secure storage is unavailable and refuses to persist the credential in plaintext; it does not
 * silently downgrade. Credential values never enter renderer state, layout state, drafts or
 * logs."
 *
 * The rule has to be here, in the one function every write goes through, because the fallback is
 * always the tempting one: a credential that cannot be stored securely can still be stored, and
 * doing so looks like making the feature work. It is not — it moves a secret the user entrusted
 * to a keychain into a file anyone using the same account can read.
 */

/** A keychain, which stores the value itself and hands back an opaque reference. */
export interface Keychain {
  write(secret: string): Promise<void>;
}

/** Electron's `safeStorage`, narrowed to what storing needs. */
export interface SafeStorage {
  isAvailable(): boolean;
  encrypt(value: string): string;
}

export interface StoreCredentialInput {
  secret: string;
  keychain?: Keychain;
  safeStorage: Pick<SafeStorage, "isAvailable" | "encrypt">;
  /** Writes the encrypted value to wherever the application keeps it. */
  writeEncrypted?(encrypted: string): Promise<void>;
}

/** The message a caller shows when there is nowhere safe to put the value. */
export const SECURE_STORAGE_UNAVAILABLE = "secure storage is unavailable";

/**
 * Writes the secret to the keychain, or encrypts it with `safeStorage`, or refuses.
 *
 * The refusal is a throw with a fixed message, not the secret and not the underlying error: the
 * message travels to the renderer and into the log. "Secure storage is unavailable" is also what
 * the user can act on — a generic "could not save" tells them nothing.
 */
export async function storeCredential(input: StoreCredentialInput): Promise<void> {
  if (input.keychain !== undefined) {
    // The keychain keeps the value; nothing of it is written by this process.
    await input.keychain.write(input.secret);
    return;
  }
  if (!input.safeStorage.isAvailable()) {
    throw new Error(SECURE_STORAGE_UNAVAILABLE);
  }
  if (input.writeEncrypted === undefined) {
    // Encrypting with nowhere to put the result would look like success and store nothing, so
    // it is treated as the same missing capability rather than as a silent no-op.
    throw new Error(SECURE_STORAGE_UNAVAILABLE);
  }
  await input.writeEncrypted(input.safeStorage.encrypt(input.secret));
}
