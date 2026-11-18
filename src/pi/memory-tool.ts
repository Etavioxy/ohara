/**
 * The `memory` tool: Markdown Memory over the host's own repository.
 *
 * `docs/memory.md` §Access Interface: "The `memory` tool exposes `read`,
 * `change`, `links`, `subscribe` and `unsubscribe`, with operation-tagged
 * payloads. The authenticated identity and scope are supplied by the host." The
 * caller's identity is the session the tool was registered on, never a value
 * the model supplied; the host answers whether that identity may touch each
 * document.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import { toolFailure, undeclaredOperationMessage } from "./tool-result.js";
import type { MemoryServices } from "../memory/services.js";

export interface MemoryToolOptions {
  /** The Memory services the tool reads and writes through. */
  memoryOf(context: ApplicationToolContext): MemoryServices | undefined;
  /** Whether the caller may touch the document; denial and unavailability look alike. */
  /**
   * Authorizes the calling execution's principal for one document.
   *
   * `docs/memory.md` §Access Interface has the Identity Gate check the document's
   * historical policy beside current authorization, so a reader that only names the
   * document and the action cannot evaluate the historical side.
   */
  authorizeDocument(
    context: ApplicationToolContext,
    documentId: string,
    action: "read" | "write",
    repositoryRevision?: string,
  ): boolean;
}

const DECLARED_OPERATIONS = ["read", "change", "links", "subscribe", "unsubscribe"] as const;

export function memoryTool(options: MemoryToolOptions): ApplicationTool {
  return {
    name: "memory",
    label: "Memory",
    description:
      "Read, change, link and subscribe to Markdown Memory documents. The host checks access per document.",
    parameters: Type.Object({
      operation: Type.Union(
        DECLARED_OPERATIONS.map((operation) => Type.Literal(operation)),
        { description: "The operation the payload carries." },
      ),
      documentId: Type.Optional(Type.String({ description: "The document read, changed or linked." })),
      repositoryRevision: Type.Optional(
        Type.String({ description: "The published revision to read at; the latest when absent." }),
      ),
      expectedRepositoryRevision: Type.Optional(
        Type.String({ description: "The revision a change compares against." }),
      ),
      edits: Type.Optional(
        Type.Array(
          Type.Object({
            documentId: Type.String(),
            markdown: Type.Optional(Type.String()),
            delete: Type.Optional(Type.Boolean()),
            expectedContentRef: Type.Optional(Type.String()),
          }),
          { description: "The documents a change replaces, creates or deletes." },
        ),
      ),
      rationale: Type.Optional(Type.String({ description: "Why the change is made." })),
      direction: Type.Optional(
        Type.Union([Type.Literal("incoming"), Type.Literal("outgoing")], {
          description: "Which links the links operation lists.",
        }),
      ),
      documentIds: Type.Optional(
        Type.Array(Type.String(), { description: "The documents a subscription selects." }),
      ),
      subscriptionId: Type.Optional(Type.String({ description: "The subscription an unsubscribe removes." })),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as {
        operation?: string;
        documentId?: string;
        repositoryRevision?: string;
        expectedRepositoryRevision?: string;
        edits?: { documentId: string; markdown?: string; delete?: boolean; expectedContentRef?: string }[];
        rationale?: string;
        direction?: string;
        documentIds?: string[];
        subscriptionId?: string;
      };
      const undeclared = undeclaredOperationMessage(request.operation, DECLARED_OPERATIONS, "memory");
      if (undeclared !== undefined) return toolFailure(undeclared);
      const operation = request.operation as (typeof DECLARED_OPERATIONS)[number];

      const memory = options.memoryOf(context);
      if (memory === undefined) return toolFailure("this session has no memory repository");

      try {
        switch (operation) {
          case "read": {
            if (request.documentId === undefined) return toolFailure("memory read needs a document ID");
            if (!options.authorizeDocument(context, request.documentId, "read", request.repositoryRevision)) {
              return toolFailure("the document is not available");
            }
            const read = await memory.store.read({
              documentId: request.documentId,
              ...(request.repositoryRevision === undefined ? {} : { repositoryRevision: request.repositoryRevision }),
            });
            if (!read.available) return toolFailure("the document is not available");
            return { content: read.markdown ?? "", details: read };
          }
          case "change": {
            if (request.expectedRepositoryRevision === undefined) {
              return toolFailure("memory change needs the revision it compares against");
            }
            if (request.edits === undefined || request.edits.length === 0) {
              return toolFailure("memory change needs the edits it applies");
            }
            for (const edit of request.edits) {
              if (!options.authorizeDocument(context, edit.documentId, "write")) {
                return toolFailure("the document is not available");
              }
            }
            const revision = await memory.store.change({
              requestId: `memory-${context.toolCallId}`,
              expectedRepositoryRevision: request.expectedRepositoryRevision,
              edits: request.edits.map((edit) => ({
                documentId: edit.documentId,
                ...(edit.markdown === undefined ? {} : { markdown: edit.markdown }),
                ...(edit.delete === undefined ? {} : { delete: true as const }),
                ...(edit.expectedContentRef === undefined ? {} : { expectedContentRef: edit.expectedContentRef }),
              })),
              rationale: request.rationale ?? "changed through the memory tool",
            });
            return { content: JSON.stringify(revision), details: revision };
          }
          case "links": {
            if (request.documentId === undefined) return toolFailure("memory links needs a document ID");
            if (!options.authorizeDocument(context, request.documentId, "read", request.repositoryRevision)) {
              return toolFailure("the document is not available");
            }
            if (request.direction === "incoming") {
              const incoming = await memory.links.incoming(request.documentId, {
                ...(request.repositoryRevision === undefined ? {} : { repositoryRevision: request.repositoryRevision }),
                // The sources are judged at the revision the query resolves, so a
                // restricted source cannot be named by a collection-only grant.
                authorize: (sourceId, sourceRevision) => options.authorizeDocument(context, sourceId, "read", sourceRevision),
              });
              return { content: JSON.stringify(incoming), details: { incoming } };
            }
            const outgoing = await memory.links.outgoing(request.documentId, {
              ...(request.repositoryRevision === undefined ? {} : { repositoryRevision: request.repositoryRevision }),
              authorize: (targetId, targetRevision) => options.authorizeDocument(context, targetId, "read", targetRevision),
            });
            return { content: JSON.stringify(outgoing), details: { outgoing } };
          }
          case "subscribe": {
            if (request.documentIds === undefined || request.documentIds.length === 0) {
              return toolFailure("memory subscribe needs the documents it selects");
            }
            for (const documentId of request.documentIds) {
              if (!options.authorizeDocument(context, documentId, "read")) {
                return toolFailure("the document is not available");
              }
            }
            const subscription = memory.subscriptions.subscribe({
              executionId: context.scope.executionId,
              documentIds: request.documentIds,
            });
            return { content: JSON.stringify(subscription), details: subscription };
          }
          case "unsubscribe": {
            if (request.subscriptionId === undefined) {
              return toolFailure("memory unsubscribe needs the subscription it removes");
            }
            // A subscription belongs to the execution that created it: removing
            // it by ID alone would let any caller that learned the ID remove
            // another execution's subscription.
            memory.subscriptions.unsubscribe(request.subscriptionId, context.scope.executionId);
            return { content: `the subscription ${request.subscriptionId} was removed` };
          }
        }
      } catch (error) {
        // A refusal names the rule, never the material it refused to read.
        return toolFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
