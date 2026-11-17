/**
 * The `message` tool: explicit messages between agent executions.
 *
 * The sender is the session the tool was registered on, never a value the model
 * supplied. The recipient and the provenance are resolved by the host's
 * `Messaging`, which authenticates both endpoints and rechecks recipient
 * authorization at delivery.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import type { Messaging, MessageRequest } from "../rlm/messaging.js";

export interface MessageToolOptions {
  messaging: Messaging;
}

export function messageTool(options: MessageToolOptions): ApplicationTool {
  return {
    name: "message",
    label: "Agent message",
    description:
      "Send a message to another agent. The content must name the material it was derived from, or state that it derives from none.",
    parameters: Type.Object({
      messageId: Type.String({ description: "A stable identity for this message; a repeat is refused." }),
      recipientId: Type.String({ description: "The execution the message is for." }),
      content: Type.String({ description: "What to say." }),
      sourceRefs: Type.Optional(
        Type.Array(Type.String(), { description: "The recorded material the content was derived from." }),
      ),
      derivesFromNothing: Type.Optional(
        Type.Boolean({ description: "State that the content derives from no retained material." }),
      ),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as {
        messageId?: string;
        recipientId?: string;
        content?: string;
        sourceRefs?: string[];
        derivesFromNothing?: boolean;
      };
      if (request.messageId === undefined) return failure("a message needs a messageId");
      if (request.recipientId === undefined) return failure("a message needs a recipientId");

      const message: MessageRequest = {
        messageId: request.messageId,
        // The sender is the session, so a model cannot speak as another
        // execution.
        senderId: context.scope.executionId,
        recipientId: request.recipientId,
        sourceRefs: request.sourceRefs ?? [],
        content: request.content ?? "",
        ...(request.derivesFromNothing === undefined ? {} : { derivesFromNothing: request.derivesFromNothing }),
      };

      try {
        const accepted = options.messaging.send({ ...message });
        return {
          content: `the message was accepted with delivery ${accepted.deliveryId}`,
          details: { deliveryId: accepted.deliveryId, state: accepted.state },
        };
      } catch (error) {
        // A refusal names the rule, never the restricted source or its content.
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

function failure(message: string): ApplicationToolResult {
  return { content: message, isError: true };
}
