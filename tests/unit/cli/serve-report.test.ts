import { describe, expect, it } from "vitest";
import { workspaceUrlOf } from "../../../src/cli/serve-report.js";

/**
 * The address `serve` reports, and what it carries.
 *
 * `docs/run-lifecycle.md` §Run Executable: "`workspaceUrl` carries a pairing token, so a
 * browser or a command-line user opens the workspace without assembling a pairing itself. It
 * appears only when this run issued a token; an endpoint that already existed relays no token of
 * its own, so the field is absent."
 *
 * The shape is the one `docs/host-connection-protocol.md` §Pairing and session lifetime names: a
 * local workspace link carries the token in `/#pair=token`, and the client removes the fragment
 * before anything else runs.
 */
describe("the workspace address serve reports", () => {
  it("carries a freshly issued token in the fragment of the reported origin", () => {
    const url = workspaceUrlOf("http://127.0.0.1:4511", "token-value");

    expect(url).toBe("http://127.0.0.1:4511/#pair=token-value");
  });

  it("puts the token in the fragment rather than a query parameter", () => {
    // "Tokens are never loopback cookies, URL query parameters, ordinary workspace history or
    // agent-visible resource content." A fragment is not sent to the server, is not in a Referer
    // and is what the client strips from history.
    const url = new URL(workspaceUrlOf("http://127.0.0.1:4511", "t") ?? "");
    expect(url.search).toBe("");
    expect(url.hash).toBe("#pair=t");
  });

  it("is absent when the run issued no token", () => {
    // An endpoint that already existed relays no token of its own, so `alreadyRunning` reports
    // that fact and there is no address to hand out.
    expect(workspaceUrlOf("http://127.0.0.1:4511", undefined)).toBeUndefined();
  });

  it("reports the port the host actually bound, not the one it was asked for", () => {
    // `origin` and `port` are the advanced values when the configured port was taken; the
    // address is built from what the host is really serving on.
    expect(workspaceUrlOf("http://127.0.0.1:4513", "t")).toBe("http://127.0.0.1:4513/#pair=t");
  });
});
