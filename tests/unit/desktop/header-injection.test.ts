import { describe, expect, it } from "vitest";
import { attachAuthorization } from "../../../desktop/src/header-injection.js";

/**
 * Who attaches the bearer, and to what.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests: "The renderer holds no credential and reads no
 * token from its own storage. Every HTTP request and observation connection between it and the host has
 * Authorization attached by the shell: the shell takes the bearer from the session broker for the target
 * origin, and attaches nothing when the broker has none for that origin."
 *
 * So the decision is a request filter's: given a URL and the headers already on it, either the same
 * headers or the same headers with one more. Writing it as a function rather than inline in the Electron
 * filter is what makes "the renderer holds no credential" checkable — the renderer's own token variable
 * can stay absent while every request still authenticates.
 */
describe("attaching the bearer to a renderer's request", () => {
  const host = "http://127.0.0.1:4511";
  const session = async (origin: string) => (origin === host ? "local-credential" : undefined);

  it("attaches the host's credential to a request for the host", async () => {
    const headers = await attachAuthorization({
      url: `${host}/api/host`,
      headers: { accept: "application/json" },
      sessionToken: session,
    });

    expect(headers["authorization"]).toBe("Bearer local-credential");
    expect(headers["accept"], "an existing header was dropped").toBe("application/json");
  });

  it("attaches nothing to a request that is not for the host", async () => {
    // The workspace's own documents, and anything else the renderer can reach, are not the host: a
    // bearer sent to `app://ohara` is a credential given to a scheme that serves files.
    for (const url of ["app://ohara/index.html", "https://example.com/x", "http://127.0.0.1:4512/api/host"]) {
      const headers = await attachAuthorization({ url, headers: {}, sessionToken: session });
      expect(headers["authorization"], `${url} was given the bearer`).toBeUndefined();
    }
  });

  it("attaches nothing when the broker holds nothing", async () => {
    // A window opened before a host was found is a workspace with no data; sending `Bearer undefined`
    // would read as a rejected token rather than as no session.
    const headers = await attachAuthorization({
      url: `${host}/api/host`,
      headers: {},
      sessionToken: async () => undefined,
    });

    expect(headers["authorization"]).toBeUndefined();
    expect(headers).toEqual({});
  });

  it("replaces a bearer the renderer set itself", async () => {
    // A renderer that still sets one is a renderer holding a credential, which §Credentials forbids. The
    // shell's answer wins rather than being added beside it: two `authorization` headers are a request the
    // host refuses, and keeping the renderer's would let the page choose the credential.
    const headers = await attachAuthorization({
      url: `${host}/api/host`,
      headers: { Authorization: "Bearer from-the-page" },
      sessionToken: session,
    });

    expect(headers["authorization"]).toBe("Bearer local-credential");
    expect(headers["Authorization"]).toBeUndefined();
  });

  it("attaches to the observation socket's upgrade request, which is a ws URL", async () => {
    // "Every HTTP request and observation connection": the upgrade goes through the same filter and the
    // same decision. Its URL scheme is `ws`, so `new URL(url).origin` is `ws://host` while the broker is
    // bound to the `http://host` that published the credential — comparing them raw attaches nothing, and
    // the live connection then dies in `connecting` with no error to read.
    const headers = await attachAuthorization({
      url: "ws://127.0.0.1:4511/api/observe",
      headers: { upgrade: "websocket" },
      sessionToken: session,
    });
    expect(headers["authorization"]).toBe("Bearer local-credential");
    expect(headers["upgrade"], "an existing header was dropped").toBe("websocket");

    // `wss` is `https`, not `http`: mapping it to the http origin would present the credential to a
    // different origin than the one the broker bound it to.
    const secure = await attachAuthorization({
      url: "wss://127.0.0.1:4511/api/observe",
      headers: {},
      sessionToken: session,
    });
    expect(secure["authorization"], "wss was treated as http").toBeUndefined();

    const otherPort = await attachAuthorization({
      url: "ws://127.0.0.1:4512/api/observe",
      headers: {},
      sessionToken: session,
    });
    expect(otherPort["authorization"], "a ws URL for another port was given the bearer").toBeUndefined();
  });

  it("does nothing for a request it cannot parse", async () => {
    // A filter sees every request the session makes. A malformed URL is not the host, and throwing here
    // would fail a request the page made for a reason this decision knows nothing about.
    const headers = await attachAuthorization({ url: "not a url", headers: {}, sessionToken: session });

    expect(headers).toEqual({});
  });
});
