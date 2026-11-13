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

export interface ResourceRequest {
  cwd: string;
  agentDir: string;
  instructions?: string[];
  tools: string[];
  extensions?: string[];
  settings?: Record<string, unknown>;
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

function assertAbsolute(label: string, value: string): void {
  if (!isAbsolute(value)) {
    throw new ResourcePolicyError(`${label} must be an absolute host path: ${value}`);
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
    if (request.tools.length === 0) {
      throw new ResourcePolicyError("a session must declare at least one tool; an empty list is not a default");
    }

    const instructions = request.instructions ?? [];
    const extensions = request.extensions ?? [];
    for (const path of [...instructions, ...extensions]) {
      assertAbsolute("resource path", path);
    }

    const loaderOptions: ResourceLoaderOptions = {
      cwd: request.cwd,
      agentDir: request.agentDir,
      noExtensions: extensions.length === 0,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    };
    if (extensions.length > 0) {
      loaderOptions.additionalExtensionPaths = [...extensions];
    }
    if (instructions.length > 0) {
      // The loader resolves each entry as a file path when one exists and as
      // literal text otherwise. An `@` prefix belongs to tool path parsing, not
      // to prompt input, so it would leave the file unread and the prefix in the
      // system prompt.
      loaderOptions.appendSystemPrompt = [...instructions];
    }

    return {
      cwd: request.cwd,
      agentDir: request.agentDir,
      instructions: [...instructions],
      tools: [...request.tools],
      extensions: [...extensions],
      settings: { ...(request.settings ?? {}) },
      loaderOptions,
    };
  }
}
