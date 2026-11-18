/**
 * The `alias` tool: managed CLI descriptions and their prompting bindings.
 *
 * `docs/tool-execution.md` §Alias tool: "The host supplies the authenticated
 * execution identity; a request cannot choose another identity. `bind` and
 * `unbind` require explicit Toolset configuration authority, compare the
 * expected revision and record the mutation. Merely reading a description does
 * not authorize editing a binding."
 *
 * The authority is therefore read from the session, not from the arguments: a
 * model that could name its own authority could grant itself a binding.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import { toolFailure, undeclaredOperationMessage } from "./tool-result.js";
import type { AliasTool } from "../tools/alias.js";

const DECLARED_OPERATIONS = ["list", "describe", "bind", "unbind"] as const;

export interface AliasToolOptions {
  /**
   * The catalog and bindings for the session the tool is registered on.
   *
   * The catalog is shared; the authority is not. `docs/tool-execution.md`
   * §Alias tool: "The host supplies the authenticated execution identity; a
   * request cannot choose another identity. `bind` and `unbind` require explicit
   * Toolset configuration authority." The authority is therefore resolved per
   * call from the session, not captured with the catalog.
   */
  aliasOf(context: ApplicationToolContext): AliasTool | undefined;
  /**
   * Whether this session may change a binding.
   *
   * Read per call for the same reason the tool authority is: a scope can be
   * narrowed while a session is live, and a cached answer would keep the old
   * permission.
   */
  mayConfigureToolset(context: ApplicationToolContext): boolean;
}

interface AliasToolArguments {
  operation?: string;
  parentId?: string;
  nodeId?: string;
  cliId?: string;
  promptTemplateRef?: string;
  expectedRevision?: string;
}

export function aliasTool(options: AliasToolOptions): ApplicationTool {
  return {
    name: "alias",
    label: "Managed CLI description",
    description:
      "List or describe a managed CLI, or bind it to a prompting template. Binding changes need Toolset configuration authority.",
    parameters: Type.Object({
      operation: Type.Union(DECLARED_OPERATIONS.map((operation) => Type.Literal(operation))),
      parentId: Type.Optional(Type.String({ description: "The category list narrows to." })),
      nodeId: Type.Optional(Type.String({ description: "The catalog node describe addresses." })),
      cliId: Type.Optional(Type.String({ description: "The CLI a binding names." })),
      promptTemplateRef: Type.Optional(Type.String({ description: "The prompting template a binding references." })),
      expectedRevision: Type.Optional(
        Type.String({ description: "The catalog revision the caller read; a mismatch is refused." }),
      ),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as AliasToolArguments;
      const undeclared = undeclaredOperationMessage(request.operation, DECLARED_OPERATIONS, "alias");
      if (undeclared !== undefined) return toolFailure(undeclared);

      const alias = options.aliasOf(context);
      if (alias === undefined) return toolFailure("this session has no toolset catalog");
      const authority = { mayConfigureToolset: options.mayConfigureToolset(context) };
      const operation = request.operation as (typeof DECLARED_OPERATIONS)[number];

      try {
        switch (operation) {
          case "list": {
            const listed = alias.list(request.parentId);
            return { content: JSON.stringify(listed), details: { nodes: listed } };
          }
          case "describe": {
            if (request.nodeId === undefined) return toolFailure("describe needs the nodeId it addresses");
            const described = alias.describe(request.nodeId);
            return { content: described.renderedGuidance, details: described };
          }
          case "bind": {
            if (request.cliId === undefined) return toolFailure("bind needs the cliId it binds");
            if (request.promptTemplateRef === undefined) {
              return toolFailure("bind needs the promptTemplateRef it references");
            }
            if (request.expectedRevision === undefined) {
              return toolFailure("bind needs the catalog revision the caller read");
            }
            const binding = await alias.bind(
              {
                cliId: request.cliId,
                promptTemplateRef: request.promptTemplateRef,
                expectedRevision: request.expectedRevision,
              },
              authority,
            );
            return { content: JSON.stringify(binding), details: binding };
          }
          default: {
            if (request.cliId === undefined) return toolFailure("unbind needs the cliId it unbinds");
            if (request.expectedRevision === undefined) {
              return toolFailure("unbind needs the catalog revision the caller read");
            }
            await alias.unbind({ cliId: request.cliId, expectedRevision: request.expectedRevision }, authority);
            return { content: `unbound ${request.cliId}`, details: { cliId: request.cliId } };
          }
        }
      } catch (error) {
        return toolFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
