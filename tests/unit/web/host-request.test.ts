import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRequest } from "../../../app/link/host-request.js";

/**
 * The renderer's single request seam.
 *
 * `docs/desktop-app.md` §Workspace origin: the document is served from `app://ohara` and the data from the host
 * origin, so a request has to be addressed absolutely or it resolves against the scheme that serves documents.
 * §Credentials on ordinary requests: the shell attaches the bearer only to requests bound for the host.
 *
 * `tests/unit/web/host-address.test.ts` establishes what `hostUrlOf` returns. What is left here is the composition
 * the six broken call sites skipped — that the URL it returns is what `fetch` is actually given, and that the path
 * arrives on the host rather than on the page's origin.
 *
 * The substitute is `fetch` itself, replaced at the global: it is the boundary this module exists to sit on, and
 * nothing else is faked. A test that instead passed a resolved URL would prove the argument, not the call.
 */
describe("the renderer's request seam", () => {
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
    vi.restoreAllMocks();
  });

  it("sends the absolute host URL, not the path", async () => {
    const called: string[] = [];
    globalThis.fetch = ((url: string) => {
      called.push(url);
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    await hostRequest({ hostOrigin: "http://127.0.0.1:4511", pageOrigin: "app://ohara" }, "/api/search");

    // The whole URL: a path left on the page's origin and a missing host both differ from this string.
    expect(called).toEqual(["http://127.0.0.1:4511/api/search"]);
  });

  it("passes the init through unchanged", async () => {
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
    let received: RequestInit | undefined;
    globalThis.fetch = ((_url: string, argument?: RequestInit) => {
      received = argument;
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    await hostRequest({ hostOrigin: "http://127.0.0.1:4511", pageOrigin: "app://ohara" }, "/api/search", init);

    expect(received).toEqual(init);
  });

  it("sends nothing when there is no host to address", async () => {
    // The pairing-free case: a packet opened with no shell and no host. `hostUrlOf` throws rather than returning a
    // path, and the request must not be made at all — a relative one would be answered by the document's scheme.
    const called: string[] = [];
    globalThis.fetch = ((url: string) => {
      called.push(url);
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    // Synchronously, because the address is built before anything is sent: the throw is the address's fault, not a
    // rejection to be awaited, and a caller that awaits a promise here would never see it during the call.
    expect(() => hostRequest({ pageOrigin: "app://ohara" }, "/api/host")).toThrow(/no host/);
    expect(called).toEqual([]);
  });
});
