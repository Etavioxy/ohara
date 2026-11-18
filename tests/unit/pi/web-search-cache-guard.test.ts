import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { webSearchCacheGuard, type WebSearchCacheAuthorization } from "../../../src/pi/web-search-cache-guard.js";

/**
 * `docs/tool-execution.md` §Web Search extension: "The host records which
 * execution and policies own each returned response ID, rejects unauthorized
 * cached-content requests before extension invocation, and rechecks material
 * policy before disclosure. A tool path lacking enforceable cache authorization
 * is unavailable to restricted sessions."
 */

type ToolCallHandler = (event: { toolName: string; input: Record<string, unknown> }) => unknown;
type ToolResultHandler = (event: { toolName: string; details: unknown }) => unknown;

/** A stand-in for the SDK's extension API that records the handlers it receives. */
function extensionApi(): {
  api: ExtensionAPI;
  call: ToolCallHandler;
  result: ToolResultHandler;
} {
  let call: ToolCallHandler | undefined;
  let result: ToolResultHandler | undefined;
  const api = {
    on: (event: string, handler: unknown) => {
      if (event === "tool_call") call = handler as ToolCallHandler;
      if (event === "tool_result") result = handler as ToolResultHandler;
      return () => {};
    },
  } as unknown as ExtensionAPI;
  return {
    api,
    call: (event) => {
      if (call === undefined) throw new Error("the guard registered no tool_call handler");
      return call(event);
    },
    result: (event) => {
      if (result === undefined) throw new Error("the guard registered no tool_result handler");
      return result(event);
    },
  };
}

function authorization(overrides: Partial<WebSearchCacheAuthorization> = {}): WebSearchCacheAuthorization & {
  recorded: { responseId: string; executionId: string }[];
} {
  const recorded: { responseId: string; executionId: string }[] = [];
  return {
    recorded,
    recordResponse: (responseId, executionId) => recorded.push({ responseId, executionId }),
    authorizesRead: () => true,
    authorizesToolCall: () => true,
    authorizesOutbound: () => true,
    ...overrides,
  };
}

describe("webSearchCacheGuard", () => {
  it("records the response ID a search returned", () => {
    const auth = authorization();
    const { api, result } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    result({ toolName: "web_search", details: { responseId: "response-1" } });

    expect(auth.recorded).toEqual([{ responseId: "response-1", executionId: "execution-1" }]);
  });

  it("records the response ID a fetch returned", () => {
    const auth = authorization();
    const { api, result } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    result({ toolName: "fetch_content", details: { responseId: "response-2" } });

    expect(auth.recorded).toEqual([{ responseId: "response-2", executionId: "execution-1" }]);
  });

  it("records nothing for a tool that produces no response ID", () => {
    const auth = authorization();
    const { api, result } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    result({ toolName: "source_check", details: { checked: true } });

    expect(auth.recorded).toEqual([]);
  });

  it("blocks a cached-content request the execution is not authorized for", () => {
    // The refusal happens before the extension runs, so it does not depend on
    // the extension's own behaviour.
    const auth = authorization({ authorizesRead: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    const outcome = call({ toolName: "get_search_content", input: { responseId: "response-9" } });

    expect(outcome).toMatchObject({ block: true });
    expect((outcome as { reason: string }).reason).toContain("response-9");
  });

  it("lets an authorized cached-content request through", () => {
    const auth = authorization({ authorizesRead: () => true });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    expect(call({ toolName: "get_search_content", input: { responseId: "response-1" } })).toBeUndefined();
  });

  it("asks about the session's own execution, not one the call names", () => {
    // A model that could name its own execution could read another session's
    // cached content, so the identity comes from the guard's construction.
    const asked: { responseId: string; executionId: string }[] = [];
    const auth = authorization({
      authorizesRead: (responseId, executionId) => {
        asked.push({ responseId, executionId });
        return true;
      },
    });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    call({
      toolName: "get_search_content",
      input: { responseId: "response-1", executionId: "execution-2" },
    });

    expect(asked).toEqual([{ responseId: "response-1", executionId: "execution-1" }]);
  });

  it("leaves a request that names no response ID to the extension's own argument error", () => {
    const auth = authorization({ authorizesRead: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    expect(call({ toolName: "get_search_content", input: {} })).toBeUndefined();
  });

  it("does not intercept a tool it does not guard", () => {
    const auth = authorization({ authorizesRead: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    expect(call({ toolName: "bash", input: { command: "ls" } })).toBeUndefined();
  });

  it("blocks a search call the execution's scope does not admit", () => {
    // `docs/tool-execution.md` §Web Search extension: "Before invoking it, the
    // host checks tool authority and outbound-material policy." The session's
    // tool list is built once at launch, so the authority is answered per call.
    const auth = authorization({ authorizesToolCall: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    const outcome = call({ toolName: "web_search", input: { query: "visa" } });

    expect(outcome).toMatchObject({ block: true });
    expect((outcome as { reason: string }).reason).toContain("web_search");
  });

  it("lets a search call the scope admits through", () => {
    const auth = authorization({ authorizesToolCall: () => true });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    expect(call({ toolName: "web_search", input: { query: "visa" } })).toBeUndefined();
  });

  it("gates every Web Search tool by tool authority", () => {
    const auth = authorization({ authorizesToolCall: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    for (const toolName of ["web_search", "fetch_content", "get_search_content", "source_check"]) {
      const outcome = call({ toolName, input: {} });
      expect(outcome).toMatchObject({ block: true });
    }
  });

  it("asks the tool-authority check about the session's own execution", () => {
    const asked: { toolName: string; executionId: string }[] = [];
    const auth = authorization({
      authorizesToolCall: (toolName, executionId) => {
        asked.push({ toolName, executionId });
        return true;
      },
    });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    call({ toolName: "fetch_content", input: { url: "https://example.test" } });

    expect(asked).toEqual([{ toolName: "fetch_content", executionId: "execution-1" }]);
  });

  it("blocks a search whose execution may not disclose material to the service", () => {
    // `docs/tool-execution.md` §Data-flow labels: "External disclosure also
    // requires authorization for the receiving service; granting a search tool
    // does not declassify private query content." The query is the disclosure,
    // so the outbound policy is answered before the extension runs.
    const auth = authorization({ authorizesOutbound: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    const outcome = call({ toolName: "web_search", input: { query: "visa" } });

    expect(outcome).toMatchObject({ block: true });
    expect((outcome as { reason: string }).reason).toContain("disclose");
  });

  it("blocks a source check whose execution may not disclose material to the service", () => {
    // The host does not control what the extension's source check transmits, so
    // it is gated by the outbound policy like the search and fetch calls.
    const auth = authorization({ authorizesOutbound: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    const outcome = call({ toolName: "source_check", input: { sources: ["https://example.test"] } });

    expect(outcome).toMatchObject({ block: true });
  });

  it("does not gate a cached-content read by the outbound policy", () => {
    // Reading cached content back sends nothing to the service; its gate is the
    // cached-read authorization, not the disclosure grant.
    const auth = authorization({ authorizesOutbound: () => false });
    const { api, call } = extensionApi();
    webSearchCacheGuard({ executionId: "execution-1", authorization: auth })(api);

    expect(call({ toolName: "get_search_content", input: { responseId: "response-1" } })).toBeUndefined();
  });
});
