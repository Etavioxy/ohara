/**
 * The `context` tool: programmatic inspection of retained material.
 *
 * The tool is the model-side entry to `ContextTool`; it carries no authority of
 * its own. Every reference is authorized by the host's own policy before the
 * material is read, and the tool re-checks on use rather than trusting the
 * handle it was given.
 *
 * `docs/rlm-runtime.md` §Model Input: "`open` accepts only concrete content
 * references of kind `material`, `probe`, `report`, `memory_revision` or
 * `session_entry`". An undeclared operation is refused rather than passed
 * through.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import { toolFailure, undeclaredOperationMessage } from "./tool-result.js";
import type { ContextTool } from "../rlm/context-tool.js";

const DECLARED_OPERATIONS = ["open", "inspect", "compute"] as const;

export interface ContextToolOptions {
  context: ContextTool;
}

interface ContextToolArguments {
  operation?: string;
  reference?: string;
  handleId?: string;
  handleIds?: string[];
  range?: { start: number; end: number };
  terms?: string[];
  maxBytes?: number;
  program?: string;
  maxOutputBytes?: number;
}

export function contextTool(options: ContextToolOptions): ApplicationTool {
  return {
    name: "context",
    label: "Context inspection",
    description:
      "Open a retained material reference, inspect a handle by byte range or literal terms, or compute over handles.",
    parameters: Type.Object({
      operation: Type.Union(DECLARED_OPERATIONS.map((operation) => Type.Literal(operation))),
      reference: Type.Optional(Type.String({ description: "The concrete content reference open resolves." })),
      handleId: Type.Optional(
        Type.String({ description: "The handle inspect addresses; a continuation handle is one." }),
      ),
      handleIds: Type.Optional(Type.Array(Type.String(), { description: "The handles compute reads." })),
      range: Type.Optional(
        Type.Object(
          { start: Type.Number(), end: Type.Number() },
          { description: "A UTF-8 aligned byte range of the material." },
        ),
      ),
      terms: Type.Optional(Type.Array(Type.String(), { description: "Literal match terms; offsets refer to original bytes." })),
      maxBytes: Type.Optional(
        Type.Number({ description: "The positive maximum result size inspect honours." }),
      ),
      program: Type.Optional(Type.String({ description: "The TypeScript program compute runs." })),
      maxOutputBytes: Type.Optional(Type.Number({ description: "The output ceiling compute honours." })),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as ContextToolArguments;
      const undeclared = undeclaredOperationMessage(request.operation, DECLARED_OPERATIONS, "context");
      if (undeclared !== undefined) return toolFailure(undeclared);
      const operation = request.operation as (typeof DECLARED_OPERATIONS)[number];

      try {
        switch (operation) {
          case "open": {
            if (request.reference === undefined) return toolFailure("open needs the reference it resolves");
            const handle = options.context.open(request.reference, context.scope.executionId);
            return { content: JSON.stringify(handle), details: handle };
          }
          case "inspect": {
            if (request.handleId === undefined) return toolFailure("inspect needs the handleId it addresses");
            if (request.maxBytes === undefined) {
              // `docs/rlm-runtime.md` §Model Input: "`inspect` accepts a handle,
              // either byte range or literal match terms, and a positive maximum
              // result size." The size is the caller's to state: a tool that
              // filled in its own number would report a bound the caller never
              // chose.
              return toolFailure("inspect needs the maximum result size it honours");
            }
            const inspected = options.context.inspect({
              handleId: request.handleId,
              maxBytes: request.maxBytes,
              // The caller is the session asking now, so a handle passed to
              // another execution is rechecked against that execution.
              callerExecutionId: context.scope.executionId,
              ...(request.range === undefined ? {} : { range: request.range }),
              ...(request.terms === undefined ? {} : { terms: request.terms }),
            });
            return { content: JSON.stringify(inspected), details: inspected };
          }
          case "compute": {
            if (request.handleIds === undefined) return toolFailure("compute needs the handleIds it reads");
            if (request.program === undefined) return toolFailure("compute needs the program it runs");
            if (request.maxOutputBytes === undefined) {
              // A computation with no ceiling is the unbounded result the
              // contract forbids, so the caller states one rather than the tool
              // inventing a number the caller never chose.
              return toolFailure("compute needs the output ceiling it honours");
            }
            const computed = await options.context.compute({
              handleIds: request.handleIds,
              program: request.program,
              maxOutputBytes: request.maxOutputBytes,
              // The caller is the session, so a child the program launches
              // belongs to it rather than to whoever constructed the tool.
              callerExecutionId: context.scope.executionId,
              // The compute tool call is the computation's identity: child
              // requests derive idempotency from it and the program's call key,
              // and a checkpoint-branch replay re-issues the same call id.
              computationId: context.toolCallId,
              // The tool call's own signal, so a cancelled call stops the
              // computation rather than leaving it running.
              ...(context.signal === undefined ? {} : { signal: context.signal }),
            });
            return { content: JSON.stringify(computed), details: computed };
          }
          default:
            // The membership check above already refused an undeclared
            // operation; this branch exists so the switch is exhaustive for the
            // type checker rather than falling out with no result.
            return toolFailure(`the context tool does not declare the operation ${operation}`);
        }
      } catch (error) {
        // A refusal names the rule, never the material it refused to read.
        return toolFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
