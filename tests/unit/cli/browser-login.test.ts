import { afterEach, describe, expect, it } from "vitest";
import { BrowserLogin } from "../../../src/cli/browser-login.js";

const running: BrowserLogin[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((login) => login.close()));
});

/**
 * `docs/onboarding.md` §Credential: "**Browser sign-in** opens the provider's
 * authorization page on a loopback listener. The user signs in there; the provider
 * redirects back to the loopback address with a code, and onboarding exchanges it for a
 * token. The `state` parameter is generated per attempt and consumed once, so a redirect
 * that does not match the attempt is refused. A listener that receives nothing within its
 * timeout closes and reports the timeout rather than waiting indefinitely."
 *
 * The `state` check is the security property: without it, any page that can reach the
 * loopback port can hand this process a code it did not ask for.
 */
describe("browser sign-in", () => {
  it("refuses a redirect whose state does not match the attempt", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => `https://provider.example/authorize?redirect=${redirect}` });
    running.push(login);
    const { redirectUrl } = await login.listen();

    // The wrong state is refused, and the listener stays open for the correct redirect:
    // "Refused; the listener stays open for the correct redirect until its timeout".
    const wrong = await login.submit(`${redirectUrl}?code=abc&state=not-the-state`);
    expect(wrong).toEqual({ accepted: false, reason: "state_mismatch" });
    // The listener is still open: a stray local request must not be able to deny the
    // sign-in by closing it.
    expect(login.isListening).toBe(true);

    const right = await login.submit(`${redirectUrl}?code=abc&state=${login.state}`);
    expect(right).toEqual({ accepted: true, code: "abc" });
  });

  it("consumes the state once, so a replayed redirect is refused", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(login);
    const { redirectUrl } = await login.listen();
    const url = `${redirectUrl}?code=abc&state=${login.state}`;

    expect(await login.submit(url)).toEqual({ accepted: true, code: "abc" });
    // The same URL a second time is a replay, not a second success.
    expect(await login.submit(url)).toEqual({ accepted: false, reason: "state_consumed" });
  });

  it("reports a provider error rather than waiting for a code that will not come", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(login);
    const { redirectUrl } = await login.listen();

    const result = await login.submit(`${redirectUrl}?error=access_denied&state=${login.state}`);

    // The provider said no; waiting out the timeout would make a refusal look like a
    // network problem.
    expect(result).toEqual({ accepted: false, reason: "provider_error", error: "access_denied" });
  });

  it("closes and reports a timeout when nothing arrives", async () => {
    const login = new BrowserLogin({ timeoutMs: 50, authorizeUrl: (redirect) => redirect });
    running.push(login);
    await login.listen();

    // "A listener that receives nothing within its timeout closes and reports the timeout
    // rather than waiting indefinitely."
    await expect(login.waitForCode()).rejects.toThrow("browser_login_timeout");
    expect(login.isListening).toBe(false);
  });

  it("binds loopback rather than a routable address", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(login);
    const { redirectUrl } = await login.listen();

    // A listener a remote page could reach would be a listener that could be handed a
    // code on the user's behalf.
    expect(new URL(redirectUrl).hostname).toBe("127.0.0.1");
  });

  it("generates a fresh state for each attempt", async () => {
    const first = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    const second = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(first, second);

    // A reused state would make one attempt's redirect valid for another's.
    expect(first.state).not.toBe(second.state);
    expect(first.state.length).toBeGreaterThan(16);
  });
});

/**
 * The listener is the part a browser actually reaches, and the rules have to hold on that
 * path, not only on the `submit` call the handler delegates to. A mismatch that closed the
 * listener in `#handle` would leave every check above green.
 */
describe("the callback path a browser reaches", () => {
  it("answers a mismatched state with 400, keeps listening, and accepts the right one", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(login);
    const { redirectUrl } = await login.listen();
    const origin = new URL(redirectUrl).origin;

    const wrong = await fetch(`${origin}/callback?code=abc&state=not-the-state`);
    expect(wrong.status).toBe(400);
    expect(login.isListening).toBe(true);

    const right = await fetch(`${origin}/callback?code=abc&state=${login.state}`);
    expect(right.status).toBe(200);
    // The page names the outcome and never the code: a screenshot of it is worth nothing.
    const body = await right.text();
    expect(body).not.toContain("abc");
    expect(login.isListening).toBe(false);
  });

  it("closes the listener when the provider reports an error", async () => {
    const login = new BrowserLogin({ timeoutMs: 5_000, authorizeUrl: (redirect) => redirect });
    running.push(login);
    const { redirectUrl } = await login.listen();
    const origin = new URL(redirectUrl).origin;

    const denied = await fetch(`${origin}/callback?error=access_denied&state=${login.state}`);

    expect(denied.status).toBe(400);
    expect(login.isListening).toBe(false);
  });
});
