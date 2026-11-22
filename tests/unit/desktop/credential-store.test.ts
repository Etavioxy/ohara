import { describe, expect, it } from "vitest";
import { storeCredential } from "../../../desktop/src/credential-store.js";

/**
 * `docs/desktop-app.md` §Credentials: "Credential values are stored through the operating system
 * keychain or Electron `safeStorage`. When neither is available, the application reports that
 * secure storage is unavailable and refuses to persist the credential in plaintext; it does not
 * silently downgrade."
 *
 * The rule exists because the fallback is always the tempting one: a credential that cannot be
 * stored securely can still be stored, and doing so looks like making the feature work. It is
 * not — it is moving a secret the user entrusted to a keychain into a file anyone at the same
 * account can read.
 */
describe("storeCredential", () => {
  it("stores through the keychain when one is available", async () => {
    const written: string[] = [];
    await storeCredential({
      secret: "tok_live_value",
      keychain: { write: async (value: string) => void written.push(value) },
      safeStorage: { isAvailable: () => true, encrypt: (value: string) => `enc:${value}` },
    });

    expect(written).toEqual(["tok_live_value"]);
  });

  it("falls back to safeStorage when no keychain is available", async () => {
    const written: string[] = [];
    await storeCredential({
      secret: "tok_live_value",
      safeStorage: { isAvailable: () => true, encrypt: (value: string) => `enc:${value}` },
      writeEncrypted: async (value: string) => void written.push(value),
    });

    expect(written).toEqual(["enc:tok_live_value"]);
  });

  it("refuses rather than storing plaintext when neither is available", async () => {
    // "refuses to persist the credential in plaintext; it does not silently downgrade."
    const written: string[] = [];
    await expect(
      storeCredential({
        secret: "tok_live_value",
        safeStorage: { isAvailable: () => false, encrypt: (v: string) => v },
        writeEncrypted: async (value: string) => void written.push(value),
      }),
    ).rejects.toThrow(/secure storage is unavailable/i);
    expect(written).toEqual([]);
  });

  it("does not report the secret when it refuses", async () => {
    // The refusal travels to the renderer and into the log, so a message carrying the value
    // would defeat the rule by another route.
    const failure = await storeCredential({
      secret: "tok_live_value",
      safeStorage: { isAvailable: () => false, encrypt: (v: string) => v },
    }).catch((error: unknown) => String(error));

    expect(String(failure)).not.toContain("tok_live_value");
  });

  it("reports unavailability rather than an encryption failure", async () => {
    // Two different outcomes: a keychain that is missing from the system, and one that is
    // present but failed. A user told "could not save" cannot act; one told secure storage is
    // unavailable can enable it.
    const missing = await storeCredential({
      secret: "s",
      safeStorage: { isAvailable: () => false, encrypt: (v: string) => v },
    }).catch((error: Error) => error.message);

    expect(String(missing)).toBe("secure storage is unavailable");
  });
});
