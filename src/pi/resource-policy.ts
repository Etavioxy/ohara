/**
 * Resolves the resources a session may load.
 *
 * The SDK's default discovery is not an access policy: project context files,
 * user extensions, prompt templates, skills and MCP integrations are not
 * inherited merely because a session has a working directory. This module turns
 * an explicit resource request into loader options that disable every kind the
 * caller did not name.
 */

import { isAbsolute } from "node:path";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

export interface ResourceRequest {
  cwd: string;
  agentDir: string;
  instructions?: string[];
  tools: string[];
  extensions?: string[];
  settings?: Record<string, unknown>;
  /** The application's own system prompt; the SDK default is a coding assistant. */
  systemPrompt?: string;
  /**
   * Load the Web Search extension.
   *
   * `docs/tool-execution.md` §Web Search extension: "Load the existing
   * pi-web-access extension through the SDK resource loader. Its native tools
   * are `web_search`, `fetch_content`, `get_search_content` and `source_check`;
   * their parameter and response schemas remain owned by the extension."
   *
   * The extension is named by its installed package directory rather than by a
   * copy of its tool declarations, so the schemas stay the extension's.
   *
   * `cacheGuard` is the host's own extension, loaded alongside it. The contract
   * requires the host to record response-ID ownership and to reject unauthorized
   * cached-content requests before the extension runs; a guard that is not
   * loaded cannot do either, so a request that names an extension path without
   * one is refused rather than loaded unguarded.
   */
  webSearch?: { extensionPath: string; cacheGuard: InlineExtension };
}

export interface ResourceLoaderOptions {
  cwd: string;
  agentDir: string;
  noExtensions: boolean;
  noSkills: boolean;
  noPromptTemplates: boolean;
  noThemes: boolean;
  noContextFiles: boolean;
  additionalExtensionPaths?: string[];
  additionalSkillPaths?: string[];
  additionalPromptTemplatePaths?: string[];
  /** Extensions supplied as factories rather than files; the host's own guards. */
  extensionFactories?: InlineExtension[];
  systemPrompt?: string;
  appendSystemPrompt?: string[];
}

export interface ResolvedResourcePolicy {
  cwd: string;
  agentDir: string;
  instructions: string[];
  tools: string[];
  extensions: string[];
  settings: Record<string, unknown>;
  loaderOptions: ResourceLoaderOptions;
}

export class ResourcePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResourcePolicyError";
  }
}

/**
 * The settings keys the session SDK accepts.
 *
 * The SDK's own schema is not exported at runtime, so the key set is declared
 * here. A settings record is checked against it before it reaches
 * `SettingsManager.applyOverrides`, which merges whatever it is given into the
 * live settings without validating key names.
 */
const SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "compaction",
  "branchSummary",
  "retry",
  "terminal",
  "images",
  "enabledModels",
  "defaultTools",
  "doubleEscapeAction",
  "treeFilterMode",
  "thinkingBudgets",
  "editorPaddingX",
  "outputPad",
  "autocompleteMaxVisible",
  "showHardwareCursor",
  "markdown",
  "warnings",
  "codemode",
  "sessionDir",
  "httpProxy",
  "httpIdleTimeoutMs",
  "cacheWarming",
  "websocketConnectTimeoutMs",
  "tuiMode",
  "fullscreenExitOutput",
  "fullscreenScrollbar",
  "fullscreenCopyOnSelect",
  "fullscreenWheelScrollLines",
  "queueMode",
  "websockets",
]);

function assertSettings(settings: Record<string, unknown>): void {
  for (const key of Object.keys(settings)) {
    if (!SETTINGS_KEYS.has(key)) {
      throw new ResourcePolicyError(`unknown session setting: ${key}`);
    }
  }
}

function assertAbsolute(label: string, value: string): void {
  if (!isAbsolute(value)) {
    throw new ResourcePolicyError(`${label} must be an absolute host path: ${value}`);
  }
}

/**
 * Rejects a tool list that is not an allowlist.
 *
 * The SDK treats a list made only of `+name` and `-name` entries as modifiers on
 * the default selection, which would hand a restricted scope the default
 * built-in tools. A scope that names tools must name them plainly.
 */
function assertAllowlist(tools: readonly string[]): void {
  if (tools.length === 0) {
    throw new ResourcePolicyError("a session must declare at least one tool; an empty list is not a default");
  }
  const modifiersOnly = tools.every((tool) => tool.startsWith("+") || tool.startsWith("-"));
  if (modifiersOnly) {
    throw new ResourcePolicyError(
      "a tool list of only +name and -name entries is not an allowlist; it would fall back to the default tools",
    );
  }
}

export class ResourcePolicyResolver {
  /**
   * Produces the explicit resource policy for one session.
   *
   * Every resource kind is disabled unless the caller named it, so a working
   * directory cannot silently contribute instructions, extensions or skills.
   */
  resolve(request: ResourceRequest): ResolvedResourcePolicy {
    assertAbsolute("cwd", request.cwd);
    assertAbsolute("agentDir", request.agentDir);
    assertAllowlist(request.tools);
    assertSettings(request.settings ?? {});

    const instructions = request.instructions ?? [];
    const extensions = request.extensions ?? [];
    for (const path of [...instructions, ...extensions]) {
      assertAbsolute("resource path", path);
    }
    if (request.webSearch !== undefined) {
      assertAbsolute("web search extension path", request.webSearch.extensionPath);
    }

    const loaderOptions: ResourceLoaderOptions = {
      cwd: request.cwd,
      agentDir: request.agentDir,
      // Extensions are disabled outright: enabling the kind would also load the
      // extensions the SDK discovers on its own, not just the named ones.
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    };
    if (extensions.length > 0) {
      loaderOptions.additionalExtensionPaths = [...extensions];
    }
    // The Web Search extension is loaded through the same loader as any other
    // extension, so its tools enter the same authorization path. Naming it here
    // rather than copying its declarations keeps the schemas the extension's.
    //
    // The host's cache guard is loaded with it. `docs/tool-execution.md` §Web
    // Search extension: "A tool path lacking enforceable cache authorization is
    // unavailable to restricted sessions." Loading the extension without the
    // guard would be exactly that path, so the two are added together.
    if (request.webSearch !== undefined) {
      loaderOptions.additionalExtensionPaths = [
        ...(loaderOptions.additionalExtensionPaths ?? []),
        request.webSearch.extensionPath,
      ];
      // Composed, not replaced: the guard joins the factories the resource
      // request already carries, so enabling Web Search cannot silently drop
      // another declared factory extension.
      loaderOptions.extensionFactories = [
        ...(loaderOptions.extensionFactories ?? []),
        request.webSearch.cacheGuard,
      ];
    }
    if (instructions.length > 0) {
      // The loader resolves each entry as a file path when one exists and as
      // literal text otherwise. An `@` prefix belongs to tool path parsing, not
      // to prompt input, so it would leave the file unread and the prefix in the
      // system prompt.
      loaderOptions.appendSystemPrompt = [...instructions];
    }
    if (request.systemPrompt !== undefined) {
      loaderOptions.systemPrompt = request.systemPrompt;
    }

    return {
      cwd: request.cwd,
      agentDir: request.agentDir,
      instructions: [...instructions],
      tools: [...request.tools],
      extensions: [
        ...extensions,
        ...(request.webSearch === undefined ? [] : [request.webSearch.extensionPath]),
      ],
      settings: { ...(request.settings ?? {}) },
      loaderOptions,
    };
  }
}
