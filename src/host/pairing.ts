/**
 * One-time pairing tokens.
 *
 * The host writes a token into the workspace URL; the browser posts it back once
 * and receives the session bearer token. A token is consumed on first use, so a
 * URL that leaks after the exchange cannot be replayed.
 *
 * The set is in memory: a pairing token is valid for the lifetime of the host
 * that issued it, and a restarted host issues new ones.
 */

import { randomBytes } from "node:crypto";
import type { PairingTokens } from "./server.js";

export class InMemoryPairingTokens implements PairingTokens {
  readonly #unused = new Set<string>();

  issue(): string {
    const token = randomBytes(32).toString("base64url");
    this.#unused.add(token);
    return token;
  }

  /**
   * Consumes a token.
   *
   * The delete is what makes it atomic: a second exchange of the same token finds
   * nothing, so two concurrent requests cannot both succeed.
   */
  consume(token: string): boolean {
    return this.#unused.delete(token);
  }
}
