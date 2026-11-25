import { describe, expect, it } from "vitest";
import { hostTargetOf, requestUrlOf } from "../../../desktop/src/host-target.js";

/**
 * Where the renderer sends its requests, and who decides.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell loads the workspace from a fixed application
 * origin, "not from the host origin", and a host that advanced its port would otherwise move the page
 * origin with it. So the page's own origin is the *document's* origin and never the host's: every API
 * call is a cross-origin request to an address the shell supplies.
 *
 * The address cannot be the page's `window.location.origin`: under `app://ohara` that is the workspace
 * scheme, which serves documents and answers no API.
 */
describe("the host a page sends its requests to", () => {
  it("takes the host origin the shell supplies", () => {
    expect(hostTargetOf({ hostOrigin: "http://127.0.0.1:4511", pageOrigin: "app://ohara" }))
      .toBe("http://127.0.0.1:4511");
  });

  it("is the page's own origin only when the page was served by the host itself", () => {
    // The web build is served by the host, so its own origin is the host's. That is the one case where
    // the two are the same value, and it is not the case this module has to invent.
    expect(hostTargetOf({ pageOrigin: "http://127.0.0.1:4511" })).toBe("http://127.0.0.1:4511");
  });

  it("is nothing when the shell supplies no host and the page was not served by one", () => {
    // A packet opened without a host is a workspace with no data, not a workspace that sends its API
    // calls to `app://ohara` and reports the resulting failures as server errors.
    expect(hostTargetOf({ pageOrigin: "app://ohara" })).toBeUndefined();
    expect(hostTargetOf({ pageOrigin: "null" })).toBeUndefined();
  });

  it("builds an absolute URL against the host, not against the page", () => {
    expect(requestUrlOf("/api/host", "http://127.0.0.1:4511")).toBe("http://127.0.0.1:4511/api/host");
    expect(requestUrlOf("/api/query", "http://127.0.0.1:4511")).toBe("http://127.0.0.1:4511/api/query");
  });

  it("refuses to build a URL with no host", () => {
    // A caller that reached here without a host has nothing to address. Returning a relative path would
    // make the request go to the workspace scheme, which answers 404 for every API route and reads as a
    // broken host rather than as a workspace with none.
    expect(() => requestUrlOf("/api/host", undefined)).toThrow(/no host/);
  });
});
