/**
 * The host's Web Search cache authorization extension.
 *
 * `docs/tool-execution.md` §Web Search extension: "The host records which
 * execution and policies own each returned response ID, rejects unauthorized
 * cached-content requests before extension invocation, and rechecks material
 * policy before disclosure. A tool path lacking enforceable cache authorization
 * is unavailable to restricted sessions."
 *
 * The extension is loaded as a factory rather than a file, because the checks it
 * performs are the host's own: it reads the store and the policy store, neither
 * of which a file on disk could reach. `DefaultResourceLoaderOptions` accepts
 * `extensionFactories` for exactly this, so the guard runs in the same tool
 * pipeline as the extension it guards.
 *
 * The cache root is process-wide, so the ownership record is what separates one
 * session's fetched content from another's. A response ID the host never
 * recorded is refused rather than served: an unrecorded ID is either another
 * session's or one this host did not produce.
 */

import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** The tool that reads cached content back out of the extension. */
const CACHED_CONTENT_TOOL = "get_search_content";

/** The tools whose results carry a response ID the host must record. */
const RESPONSE_PRODUCING_TOOLS: ReadonlySet<string> = new Set(["web_search", "fetch_content"]);

/**
 * The tools whose invocation may send material to the receiving service.
 *
 * `docs/tool-execution.md` §Data-flow labels: "External disclosure also
 * requires authorization for the receiving service." A search or fetch sends
 * the query or URL; a source check may send material for verification — the
 * host does not control what the extension transmits, so every tool beyond the
 * cached-content read is gated by the outbound policy.
 */
const OUTBOUND_TOOLS: ReadonlySet<string> = new Set(["web_search", "fetch_content", "source_check"]);

/** The extension's tools, each of which the host gates by tool authority. */
const WEB_SEARCH_TOOLS: ReadonlySet<string> = new Set(["web_search", "fetch_content", "get_search_content", "source_check"]);

export interface WebSearchCacheAuthorization {
  /**
   * Records that this execution owns the response ID a tool just returned.
   *
   * Called from the `tool_result` handler, so the record exists before any later
   * call can ask to read it back.
   */
  recordResponse(responseId: string, executionId: string): void;
  /**
   * Whether this execution may read the cached content behind a response ID.
   *
   * `docs/tool-execution.md` §Web Search extension: the host "rejects
   * unauthorized cached-content requests before extension invocation" and
   * "rechecks material policy before disclosure". Both are answered here, before
   * the extension runs, so a refusal never depends on the extension's own
   * behaviour.
   */
  authorizesRead(responseId: string, executionId: string): boolean;
  /**
   * Whether the execution's scope admits the tool at all.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Scope controls both Pi
   * model-side tools and permitted resource operations", and §Web Search
   * extension: "Before invoking it, the host checks tool authority and
   * outbound-material policy." The session's tool list is built once at launch,
   * so a scope narrowed or revoked mid-session is answered here, per call.
   */
  authorizesToolCall(toolName: string, executionId: string): boolean;
  /**
   * Whether the execution may disclose material to the receiving service.
   *
   * `docs/tool-execution.md` §Data-flow labels: "External disclosure also
   * requires authorization for the receiving service; granting a search tool
   * does not declassify private query content." The query a search or fetch
   * sends out is that disclosure, so it is answered per call, before the
   * extension runs.
   */
  authorizesOutbound(executionId: string): boolean;
}

export interface WebSearchCacheGuardOptions {
  /** The execution the session this extension is bound to belongs to. */
  executionId: string;
  authorization: WebSearchCacheAuthorization;
}

/**
 * Builds the guard for one session.
 *
 * The execution identity is captured when the session is created, not read from
 * the tool call: a model that could name its own execution could read another
 * session's cached content.
 */
export function webSearchCacheGuard(options: WebSearchCacheGuardOptions): ExtensionFactory {
  return (pi: ExtensionAPI): void => {
    pi.on("tool_result", (event) => {
      if (!RESPONSE_PRODUCING_TOOLS.has(event.toolName)) return;
      const responseId = responseIdOf(event.details);
      if (responseId === undefined) return;
      options.authorization.recordResponse(responseId, options.executionId);
    });

    pi.on("tool_call", (event) => {
      if (!WEB_SEARCH_TOOLS.has(event.toolName)) return;
      // Tool authority is answered before anything else: a tool the execution's
      // scope does not admit is refused even when the cached content behind it
      // would have been readable.
      if (!options.authorization.authorizesToolCall(event.toolName, options.executionId)) {
        return {
          block: true,
          reason: `the ${event.toolName} tool is not in this execution's scope`,
        };
      }
      // The tools that may send material to the receiving service are the ones
      // the outbound policy gates; reading the host's own cache back sends
      // nothing and is gated by the cached-read authorization instead.
      if (OUTBOUND_TOOLS.has(event.toolName) && !options.authorization.authorizesOutbound(options.executionId)) {
        return {
          block: true,
          reason: `the ${event.toolName} call is not authorized to disclose material to the search service`,
        };
      }
      if (event.toolName !== CACHED_CONTENT_TOOL) return;
      const responseId = responseIdOf(event.input);
      // A request that names no response ID is the extension's own argument
      // error to report, not an authorization decision for the host to make.
      if (responseId === undefined) return;
      if (options.authorization.authorizesRead(responseId, options.executionId)) return;
      return {
        block: true,
        reason: `the cached content for responseId ${responseId} is not authorized for this execution`,
      };
    });
  };
}

/**
 * Reads a response ID out of a tool's arguments or details.
 *
 * The extension owns its schemas, so the host reads the field by name rather
 * than importing a type: a schema change upstream must not silently turn the
 * guard into a no-op that reports every request as authorized.
 */
function responseIdOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = (value as { responseId?: unknown }).responseId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}
