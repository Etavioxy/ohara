/**
 * Registers the application's own tools on a Pi session.
 *
 * Application tools (RLM, Memory, RAG, Goal Harness, messaging, Alias) call
 * their owning module directly from an asynchronous callback. The callback
 * carries the tool-call identity and the cancellation signal, and it re-checks
 * the caller's current authority before the module runs — a tool that was
 * permitted when the session started is not permitted forever.
 *
 * A missing host capability is reported as a tool failure. It never falls back
 * to a raw filesystem or shell path.
 */

import type { AgentToolResult, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";

/** What one tool call is allowed to do, resolved at call time. */
export interface ToolAuthority {
  permits(toolName: string): boolean;
}

export interface ApplicationToolContext {
  toolCallId: string;
  signal: AbortSignal | undefined;
  /** The upstream extension context, for tools that reach other tools. */
  upstream: ExtensionToolContext;
}

export interface ApplicationToolResult {
  content: string;
  details?: unknown;
  isError?: boolean;
}

export interface ApplicationTool<TParams extends TSchema = TSchema> {
  name: string;
  label: string;
  description: string;
  parameters: TParams;
  execute(context: ApplicationToolContext, params: Static<TParams>): Promise<ApplicationToolResult>;
}

/**
 * A host capability the tool needs is not available.
 *
 * Thrown by a tool callback; the registry turns it into a tool failure so the
 * model sees an explicit error instead of a silent fallback.
 */
export class MissingCapabilityError extends Error {
  readonly capability: string;

  constructor(capability: string) {
    super(`the host does not provide the ${capability} capability`);
    this.name = "MissingCapabilityError";
    this.capability = capability;
  }
}

export interface ApplicationToolRegistryOptions {
  /**
   * Resolves the authority for the current call.
   *
   * Read per call, not once at registration: a scope can be narrowed while a
   * session is live, and a cached answer would keep the old permission.
   */
  authority(): ToolAuthority;
}

function failure(message: string): AgentToolResult<unknown> {
  return { content: [{ type: "text", text: message }], details: {}, isError: true };
}

export class ApplicationToolRegistry {
  readonly #options: ApplicationToolRegistryOptions;
  readonly #tools = new Map<string, ApplicationTool>();

  constructor(options: ApplicationToolRegistryOptions) {
    this.#options = options;
  }

  register(tool: ApplicationTool): void {
    if (this.#tools.has(tool.name)) {
      throw new Error(`a tool named ${tool.name} is already registered`);
    }
    this.#tools.set(tool.name, tool);
  }

  /** The definitions `createAgentSession` receives as `customTools`. */
  definitions(): ToolDefinition[] {
    return [...this.#tools.values()].map((tool) => this.#definitionOf(tool));
  }

  #definitionOf(tool: ApplicationTool): ToolDefinition {
    return {
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      execute: async (toolCallId, params, signal, _onUpdate, upstream) => {
        if (!this.#options.authority().permits(tool.name)) {
          return failure(`the current scope does not permit the ${tool.name} tool`);
        }
        try {
          const result = await tool.execute(
            { toolCallId, signal, upstream },
            params as Static<TSchema>,
          );
          return {
            content: [{ type: "text", text: result.content }],
            details: result.details ?? {},
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          };
        } catch (error) {
          // A missing capability and any other callback failure both surface as a
          // tool failure: the model must not receive a raw filesystem or shell
          // fallback in place of the capability it asked for.
          return failure(error instanceof Error ? error.message : String(error));
        }
      },
    };
  }
}
