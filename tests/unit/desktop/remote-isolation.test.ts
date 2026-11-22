import { describe, expect, it } from "vitest";
import { capabilitiesFor, trustedOriginFor } from "../../../desktop/src/remote-isolation.js";

/**
 * `docs/desktop-app.md` §Remote hosts: "The shell does not load the remote host's HTML as its
 * main document, does not grant a remote origin desktop capabilities, and does not treat a
 * page's self-declared host as authoritative. A remote path is never resolved as a local path."
 *
 * These are the boundaries that make "remote is data" true. Each has a plausible way to be
 * written that looks harmless: granting capabilities by page origin (a remote page is still a
 * page), or reading the host a frame claims (it sent the frame).
 */
describe("capabilitiesFor", () => {
  it("grants the local origin the bridge", () => {
    expect(capabilitiesFor({ pageOrigin: "app://ohara", localOrigin: "app://ohara" })).toBe("full");
  });

  it("grants a remote origin nothing", () => {
    // "does not grant a remote origin desktop capabilities": the bridge exposes the keychain,
    // file picking and external opening, so a remote page holding it would hold the machine.
    expect(capabilitiesFor({ pageOrigin: "https://remote.test", localOrigin: "app://ohara" })).toBe("none");
  });

  it("compares whole origins, not prefixes", () => {
    // A prefix check would grant `app://ohara.evil.test` everything `app://ohara` has.
    expect(capabilitiesFor({ pageOrigin: "app://ohara.evil.test", localOrigin: "app://ohara" })).toBe("none");
  });

  it("treats a differently cased origin as the same origin", () => {
    // Origins compare case-insensitively; refusing the application's own page would be a bug in
    // the other direction.
    expect(capabilitiesFor({ pageOrigin: "APP://OHARA", localOrigin: "app://ohara" })).toBe("full");
  });

  it("grants nothing to an opaque origin", () => {
    // A sandboxed frame has the origin `null`; it belongs to no host and gets no capabilities.
    expect(capabilitiesFor({ pageOrigin: "null", localOrigin: "app://ohara" })).toBe("none");
  });
});

describe("trustedOriginFor", () => {
  it("trusts the origin the shell opened, not one a page declares", () => {
    // "does not treat a page's self-declared host as authoritative": the frame can say anything,
    // so the shell keeps the origin it used.
    const trusted = trustedOriginFor({
      shellOrigin: "https://remote.test",
      declaredByPage: "https://local.test",
    });

    expect(trusted).toBe("https://remote.test");
  });

  it("ignores a declaration when the shell made the connection", () => {
    expect(
      trustedOriginFor({ shellOrigin: "https://remote.test", declaredByPage: undefined }),
    ).toBe("https://remote.test");
  });

  it("refuses when the shell has no origin to trust", () => {
    // Nothing to compare against means nothing can be authorized; answering with the declared
    // origin would let the page choose its own authority.
    expect(trustedOriginFor({ shellOrigin: undefined, declaredByPage: "https://evil.test" })).toBeUndefined();
  });
});
