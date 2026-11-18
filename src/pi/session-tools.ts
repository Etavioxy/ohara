/**
 * The tool list a session is opened with.
 *
 * The SDK's `tools` option is an allowlist: a tool the session does not name is
 * denied. `docs/tool-execution.md` §Capability enforcement: "Scope controls
 * both Pi model-side tools and permitted resource operations", and admission is
 * per tool name — an extension's tools are not an all-or-none bundle, so a
 * scope that names one extension tool admits that one. A deployment without the
 * Web Search extension loads no extension rather than a stub.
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
  const web = WEB_SEARCH_TOOLS.filter((name) => options.scopeToolNames.includes(name));
  return [...native, ...web];
}
