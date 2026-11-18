/**
 * The tool list a session is opened with.
 *
 * The SDK's `tools` option is an allowlist: a tool the session does not name is
 * denied. `docs/tool-execution.md` §Capability enforcement: "Scope controls
 * both Pi model-side tools and permitted resource operations", so the list is
 * the execution's scope intersected with what the host can load — a tool the
 * scope does not name is not in the session at all, and a deployment without
 * the Web Search extension loads no extension rather than a stub.
 *
 * The Web Search tools enter as one surface: the extension loads as a unit, so
 * a scope that does not admit all four names admits none of them.
 */

const NATIVE_TOOLS = ["read", "bash", "edit", "write"] as const;

const WEB_SEARCH_TOOLS = ["web_search", "fetch_content", "get_search_content", "source_check"] as const;

export interface SessionToolsOptions {
  /** The tool names the execution's scope carries. */
  scopeToolNames: readonly string[];
  /** The installed Web Search extension's directory, or `undefined` when absent. */
  webSearchExtensionPath: string | undefined;
}

export function sessionTools(options: SessionToolsOptions): string[] {
  const native = NATIVE_TOOLS.filter((name) => options.scopeToolNames.includes(name));
  if (options.webSearchExtensionPath === undefined) return [...native];
  const admitted = WEB_SEARCH_TOOLS.every((name) => options.scopeToolNames.includes(name));
  return [...native, ...(admitted ? [...WEB_SEARCH_TOOLS] : [])];
}
