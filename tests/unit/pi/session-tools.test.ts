import { describe, expect, it } from "vitest";
import { sessionTools } from "../../../src/pi/session-tools.js";

/**
 * `docs/tool-execution.md` §Capability enforcement: "Scope controls both Pi
 * model-side tools and permitted resource operations." The session's tool list
 * is the SDK's allowlist, so a tool the execution's scope does not name is not
 * in the session at all — and the Web Search extension's tools enter as one
 * surface, because the extension loads as a unit.
 */

describe("sessionTools", () => {
  it("admits the native tools the scope names", () => {
    expect(
      sessionTools({ scopeToolNames: ["read", "write", "rlm"], webSearchExtensionPath: undefined }),
    ).toEqual(["read", "write"]);
  });

  it("admits no native tool the scope does not name", () => {
    expect(sessionTools({ scopeToolNames: ["rlm"], webSearchExtensionPath: undefined })).toEqual([]);
  });

  it("admits the Web Search tools as one surface when the scope names them all", () => {
    const web = ["web_search", "fetch_content", "get_search_content", "source_check"];
    expect(
      sessionTools(
        {
          scopeToolNames: ["read", "bash", "web_search", "fetch_content", "get_search_content", "source_check"],
          webSearchExtensionPath: "/extensions/pi-web-access/dist",
        },
      ),
    ).toEqual(["read", "bash", ...web]);
  });

  it("admits no Web Search tool when the scope names only some of them", () => {
    expect(
      sessionTools({
        scopeToolNames: ["read", "web_search", "fetch_content"],
        webSearchExtensionPath: "/extensions/pi-web-access/dist",
      }),
    ).toEqual(["read"]);
  });

  it("admits no Web Search tool when the extension is not installed", () => {
    expect(
      sessionTools({
        scopeToolNames: ["read", "bash", "web_search", "fetch_content", "get_search_content", "source_check"],
        webSearchExtensionPath: undefined,
      }),
    ).toEqual(["read", "bash"]);
  });
});
