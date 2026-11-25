import { describe, expect, it } from "vitest";
import { originTrustOf } from "../../../src/host/origin-trust.js";

/**
 * Which origins a host admits.
 *
 * `docs/host-connection-protocol.md` §Discovery and trust states the set in full: the
 * host's own origin is always allowed, enrolled client origins are "matched exactly, one
 * by one", and anything else is rejected. An enrollment "is a whole origin, scheme and
 * port included, and the comparison does no prefix matching."
 *
 * This is the decision HTTP requests and observation upgrades share. Two copies would let
 * a browser load the workspace and then have its live connection refused, which reads to
 * the user as a host that broke rather than one that does not trust them.
 */
describe("the origins a host admits", () => {
  it("admits its own origin whether or not anything is enrolled", () => {
    const trust = originTrustOf({ ownOrigin: "http://127.0.0.1:4511" });

    expect(trust.admits("http://127.0.0.1:4511")).toBe(true);
    expect(trust.admits("http://127.0.0.1:4512")).toBe(false);
  });

  it("admits an enrolled origin and refuses everything else", () => {
    const trust = originTrustOf({
      ownOrigin: "http://127.0.0.1:4511",
      trustedClientOrigins: ["app://ohara", "https://reader.example:8443"],
    });

    expect(trust.admits("app://ohara")).toBe(true);
    expect(trust.admits("https://reader.example:8443")).toBe(true);
    expect(trust.admits("https://reader.example"), "a different port is a different origin").toBe(false);
    expect(trust.admits("http://127.0.0.1:4511"), "the host's own origin is still admitted").toBe(true);
  });

  it("does not admit an origin by prefix", () => {
    // "the comparison does no prefix matching" — an enrolled origin is a whole origin, so
    // an enrolment of `app://ohara` says nothing about `app://ohara-other` or about a
    // deeper path on it.
    const trust = originTrustOf({
      ownOrigin: "http://127.0.0.1:4511",
      trustedClientOrigins: ["https://reader.example"],
    });

    expect(trust.admits("https://reader.example.evil")).toBe(false);
    expect(trust.admits("https://reader.example/path")).toBe(false);
    expect(trust.admits("https://reader.exampl")).toBe(false);
  });

  it("refuses a request with no Origin, and refuses the literal null origin", () => {
    // `Origin: null` is what a sandboxed frame and a file:// document send, and the
    // document names it: "`Origin: null` is not a trusted desktop identity." A request
    // with no Origin at all is not a browser request, so it is not what this decides —
    // the commands that send one authenticate with the host-only credential instead.
    const trust = originTrustOf({
      ownOrigin: "http://127.0.0.1:4511",
      trustedClientOrigins: ["null"],
    });

    expect(trust.admits("null"), "the literal null origin was enrolled as if it were an origin").toBe(false);
    expect(trust.admits(undefined)).toBe(false);
  });

  it("answers a preflight for an admitted origin and says nothing to anyone else", () => {
    // "A preflight is answered only for these origins, and an unenrolled origin gets the
    // result it would get without CORS support."
    const trust = originTrustOf({
      ownOrigin: "http://127.0.0.1:4511",
      trustedClientOrigins: ["app://ohara"],
    });

    const headers = trust.preflightHeadersFor("app://ohara");
    expect(headers["access-control-allow-origin"]).toBe("app://ohara");
    expect(headers["access-control-allow-methods"]).toContain("POST");
    // The header the host reads is named, because a browser preflight for a JSON request
    // would otherwise refuse the POST the client is about to send.
    expect(headers["access-control-allow-headers"]).toContain("authorization");
    expect(headers["access-control-allow-credentials"]).toBeUndefined();

    expect(trust.preflightHeadersFor("http://evil.example")).toEqual({});
  });

  it("carries the admitted origin on an ordinary cross-origin reply, and nothing otherwise", () => {
    const trust = originTrustOf({
      ownOrigin: "http://127.0.0.1:4511",
      trustedClientOrigins: ["app://ohara"],
    });

    expect(trust.responseHeadersFor("app://ohara")["access-control-allow-origin"]).toBe("app://ohara");
    // The host's own origin needs no CORS header: the request is same-origin.
    expect(trust.responseHeadersFor("http://127.0.0.1:4511")).toEqual({});
    expect(trust.responseHeadersFor("http://evil.example")).toEqual({});
  });
});
