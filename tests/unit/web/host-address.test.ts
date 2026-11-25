import { describe, expect, it } from "vitest";
import { hostUrlOf } from "../../../app/link/host-address.js";

/**
 * The address a request leaves for, as a seam.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell loads the workspace from a fixed application origin "not
 * from the host origin", so a page's own origin is the document's and never the host's. §Credentials on ordinary
 * requests then makes the consequence a hard one — the shell attaches the bearer "to every request ... between it
 * and the host", and a request that never leaves the workspace origin is not one of them.
 *
 * So the contract these cases establish is the one every call site depends on: a path handed to this function
 * comes back absolute, against the host, whatever the document's own origin is. That call sites in fact go through
 * it is `app/link/host-request.ts`'s job, and `tests/unit/web/host-request.test.ts` establishes it by replacing
 * `fetch` and reading the URL it was given.
 */
describe("the address a host request leaves for", () => {
  it("is absolute against the host the shell supplied, not the document's origin", () => {
    // The shell's case, and the one that was broken: the document is `app://ohara`, the data is elsewhere.
    const url = hostUrlOf("/api/search", { hostOrigin: "http://127.0.0.1:4511", pageOrigin: "app://ohara" });

    // The whole URL, because the property is the address: a path left on the page's origin, a missing host and a
    // wrong port all differ from this string. Comparing origins instead says less — an `app:` origin serializes as
    // `"null"`, so `origin !== "app://ohara"` would pass even with the request still on the workspace scheme.
    expect(url).toBe("http://127.0.0.1:4511/api/search");
  });

  it("carries a query string without losing it to the origin", () => {
    const url = hostUrlOf("/api/records/r-1?revision=rev-2", { hostOrigin: "http://127.0.0.1:4511", pageOrigin: "app://ohara" });

    expect(url).toBe("http://127.0.0.1:4511/api/records/r-1?revision=rev-2");
  });

  it("is the page's own origin when the host served the page", () => {
    // The web build, where the host serves the documents too: there is one origin and it is both.
    expect(hostUrlOf("/api/host", { pageOrigin: "http://127.0.0.1:4511" })).toBe("http://127.0.0.1:4511/api/host");
  });

  it("throws when there is no host to address", () => {
    // A packet opened with no shell and no host: a workspace with no data is the honest answer, and the throw
    // says which fault it is. A relative path would have been answered 404 by the scheme handler.
    expect(() => hostUrlOf("/api/host", { pageOrigin: "app://ohara" })).toThrow(/no host/);
  });
});
