/**
 * Encodes and decodes client replay cursors.
 *
 * A cursor is an AES-256-GCM encrypted and authenticated token bound to the
 * principal, root run, authorization revision and sequence. A merely
 * base64-encoded signed sequence would expose hidden-event positions, so the
 * sequence is never readable from the token.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface CursorBinding {
  principalId: string;
  rootRunId: string;
  authorizationRevision: string;
  sequence: number;
}

export interface CursorExpectation {
  principalId?: string;
  rootRunId?: string;
  authorizationRevision?: string;
}

export class CursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CursorError";
  }
}

const KEY_FILE = "cursor.key";

export class CursorCodec {
  readonly #key: Buffer;

  private constructor(key: Buffer) {
    this.#key = key;
  }

  /**
   * Loads the host's cursor key, creating it on first use. The key lives in the
   * private runtime directory so a restarted host reads its own cursors.
   */
  static async open(runtimeDirectory: string): Promise<CursorCodec> {
    await mkdir(runtimeDirectory, { recursive: true, mode: 0o700 });
    const path = join(runtimeDirectory, KEY_FILE);
    try {
      const existing = await readFile(path);
      if (existing.length !== 32) {
        throw new CursorError("cursor key has the wrong length");
      }
      return new CursorCodec(existing);
    } catch (error) {
      if (error instanceof CursorError) throw error;
      const key = randomBytes(32);
      await writeFile(path, key, { mode: 0o600 });
      return new CursorCodec(key);
    }
  }

  encode(binding: CursorBinding): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    const plaintext = Buffer.from(JSON.stringify(binding), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([nonce, tag, ciphertext]).toString("base64url");
  }

  decode(token: string, expectation: CursorExpectation = {}): CursorBinding {
    let raw: Buffer;
    try {
      raw = Buffer.from(token, "base64url");
    } catch {
      throw new CursorError("cursor is not a valid token");
    }
    if (raw.length < 12 + 16 + 1) {
      throw new CursorError("cursor is not a valid token");
    }
    const nonce = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);

    let plaintext: Buffer;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, nonce);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new CursorError("cursor authentication failed");
    }

    let binding: CursorBinding;
    try {
      binding = JSON.parse(plaintext.toString("utf8")) as CursorBinding;
    } catch {
      throw new CursorError("cursor payload is malformed");
    }

    if (expectation.principalId !== undefined && binding.principalId !== expectation.principalId) {
      throw new CursorError("cursor is bound to another principal");
    }
    if (expectation.rootRunId !== undefined && binding.rootRunId !== expectation.rootRunId) {
      throw new CursorError("cursor is bound to another run");
    }
    if (
      expectation.authorizationRevision !== undefined &&
      binding.authorizationRevision !== expectation.authorizationRevision
    ) {
      throw new CursorError("cursor authorization revision changed");
    }
    return binding;
  }
}
