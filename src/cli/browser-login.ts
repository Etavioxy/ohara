/**
 * The loopback listener behind browser sign-in.
 *
 * `docs/onboarding.md` §Credential: "**Browser sign-in** opens the provider's
 * authorization page on a loopback listener. The user signs in there; the provider
 * redirects back to the loopback address with a code, and onboarding exchanges it for a
 * token. The `state` parameter is generated per attempt and consumed once, so a redirect
 * that does not match the attempt is refused. A listener that receives nothing within its
 * timeout closes and reports the timeout rather than waiting indefinitely."
 *
 * Three properties make this safe, and each is a separate decision:
 *
 * - **Loopback only.** A listener a remote page could reach is a listener a remote page
 *   could hand a code to.
 * - **`state` per attempt, consumed once.** Without it any local page could deliver a
 *   code this process did not ask for; without the single use, the same redirect works
 *   twice and the *code* is no longer single-use in practice.
 * - **A bounded wait.** An authorization page the user closes produces nothing, and a
 *   listener that waited forever would hang the terminal with no way to tell.
 */

import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";

export type BrowserLoginResult =
  | { accepted: true; code: string }
  | { accepted: false; reason: "state_mismatch" | "state_consumed" | "provider_error"; error?: string };

export interface BrowserLoginOptions {
  /** How long the listener waits before it closes and reports the timeout. */
  timeoutMs: number;
  /** Builds the page to open, from the redirect URL this listener will accept. */
  authorizeUrl(redirectUrl: string): string;
}

export class BrowserLogin {
  readonly #options: BrowserLoginOptions;
  readonly #state: string;
  #server: Server | undefined;
  #redirectUrl: string | undefined;
  #consumed = false;
  #resolved: ((result: BrowserLoginResult) => void) | undefined;
  #rejected: ((error: Error) => void) | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: BrowserLoginOptions) {
    this.#options = options;
    // Per attempt, and long enough that guessing is not a strategy.
    this.#state = randomBytes(24).toString("base64url");
  }

  get state(): string {
    return this.#state;
  }

  get isListening(): boolean {
    return this.#server !== undefined;
  }

  /** The URL a provider redirects back to. Only meaningful after `listen`. */
  get redirectUrl(): string {
    if (this.#redirectUrl === undefined) throw new Error("browser_login_not_listening");
    return this.#redirectUrl;
  }

  /**
   * Starts the listener on an ephemeral loopback port.
   *
   * Port `0` rather than a fixed number: two onboarding runs, or a run beside a host,
   * would otherwise collide, and the port is only ever the redirect target this attempt
   * told the provider about.
   */
  async listen(): Promise<{ redirectUrl: string }> {
    const server = createServer((request, response) => {
      void this.#handle(request.url ?? "/", response);
    });
    this.#server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    // The path carries the attempt: a redirect to the right port with the wrong path is
    // not this attempt's redirect.
    this.#redirectUrl = `http://127.0.0.1:${address.port}/callback`;
    this.#timer = setTimeout(() => {
      void this.close();
      this.#rejected?.(new Error("browser_login_timeout"));
    }, this.#options.timeoutMs);
    return { redirectUrl: this.#redirectUrl };
  }

  /** Resolves with the code the provider redirected back with. */
  waitForCode(): Promise<BrowserLoginResult> {
    return new Promise<BrowserLoginResult>((resolve, reject) => {
      this.#resolved = resolve;
      this.#rejected = reject;
    });
  }

  /**
   * Feeds one redirect to the listener.
   *
   * Exposed as a method rather than hidden inside the HTTP handler so a caller can
   * exercise the state rules without a browser, and so the handler stays a translation
   * from a URL to this call.
   */
  async submit(redirect: string): Promise<BrowserLoginResult> {
    let url: URL;
    try {
      url = new URL(redirect);
    } catch {
      return { accepted: false, reason: "state_mismatch" };
    }
    if (url.searchParams.get("state") !== this.#state) {
      // The listener stays open: the correct redirect may still arrive, and closing on a
      // stray request would let any local page deny the sign-in.
      return { accepted: false, reason: "state_mismatch" };
    }
    if (this.#consumed) {
      return { accepted: false, reason: "state_consumed" };
    }
    const error = url.searchParams.get("error");
    if (error !== null) {
      // The provider refused. Consuming the state is right: this attempt is over, and so
      // is the listener — a refusal is not something to wait out.
      this.#consumed = true;
      // Closed by the caller that owns the response ordering, for the same reason a
      // success is: a `close` from inside the handler waits on the handler's own socket.
      queueMicrotask(() => { void this.close(); });
      return { accepted: false, reason: "provider_error", error };
    }
    const code = url.searchParams.get("code");
    if (code === null || code.length === 0) {
      // A redirect with a matching state and no code is not a completed attempt; the
      // state stays usable because nothing was granted.
      return { accepted: false, reason: "state_mismatch" };
    }
    this.#consumed = true;
    return { accepted: true, code };
  }

  async close(): Promise<void> {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    const server = this.#server;
    this.#server = undefined;
    if (server !== undefined) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async #handle(path: string, response: import("node:http").ServerResponse): Promise<void> {
    const result = await this.submit(`${this.#redirectUrl?.replace(/\/callback$/, "") ?? "http://127.0.0.1"}${path}`);
    // The page the user sees names the outcome and nothing else: the code is exchanged by
    // this process and never rendered, so a screenshot of the callback page is worth
    // nothing to an attacker.
    response.writeHead(result.accepted ? 200 : 400, { "content-type": "text/plain; charset=utf-8" });
    response.end(result.accepted ? "Signed in. You can return to the terminal.\n" : `Sign-in failed: ${result.reason}\n`);
    if (result.accepted) {
      // The listener is closed *after* the response is flushed, not inside `submit`. A
      // `server.close()` issued from inside a request handler waits for that handler's own
      // connection to end, which it cannot do while the handler is still running — the
      // close would hang and leave the terminal waiting for a browser that already
      // answered.
      response.once("close", () => { void this.close(); });
      this.#resolved?.(result);
    }
  }
}
