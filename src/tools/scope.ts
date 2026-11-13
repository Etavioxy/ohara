/**
 * Intersects a caller's scope with a requested child scope.
 *
 * A child scope can only narrow. Collection access and member policy are checked
 * by `ManagedAccess` in the storage layer; this module only intersects the
 * caller's scope with the requested one.
 */

import { isCommandPathAdmitted } from "./invocation-entry.js";

export type ResourceAction = "read" | "write" | "invoke" | "control" | "present";

export interface CapabilityScope {
  id: string;
  principalId: string;
  parentScopeRef?: string;
  toolNames: string[];
  commandPaths: string[];
  resources: { id: string; actions: ResourceAction[] }[];
  mayInvoke: boolean;
  messageRecipientIds: string[];
  presentationRecipientIds: string[];
}

export type ScopeRequest = Partial<
  Pick<CapabilityScope, "toolNames" | "commandPaths" | "resources" | "mayInvoke" | "messageRecipientIds" | "presentationRecipientIds">
>;

export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScopeError";
  }
}

/**
 * Narrows a list by literal membership.
 *
 * Tool names and recipient IDs are exact identifiers, so a child may only name
 * ones the caller already holds; there is no admission pattern to widen them.
 */
function narrowList(label: string, callerValues: readonly string[], requested: readonly string[] | undefined): string[] {
  if (requested === undefined) return [...callerValues];
  for (const value of requested) {
    if (!callerValues.includes(value)) {
      throw new ScopeError(`a child scope cannot add ${label} the caller does not have: ${value}`);
    }
  }
  return [...requested];
}

/**
 * Narrows command paths by admission rather than literal equality: a caller
 * holding `finance/tax/*` may delegate `finance/tax/e-tax`, and a caller
 * holding the exact path may delegate only that path.
 */
function narrowCommandPaths(callerValues: readonly string[], requested: readonly string[] | undefined): string[] {
  if (requested === undefined) return [...callerValues];
  for (const value of requested) {
    if (!isCommandPathAdmitted(callerValues, value)) {
      throw new ScopeError(`a child scope cannot add command paths the caller does not have: ${value}`);
    }
  }
  return [...requested];
}

export function resolveScope(caller: CapabilityScope, requested: ScopeRequest): CapabilityScope {
  if (requested.mayInvoke === true && !caller.mayInvoke) {
    throw new ScopeError("a child scope cannot grant itself invocation authority");
  }

  const resources: { id: string; actions: ResourceAction[] }[] = [];
  if (requested.resources === undefined) {
    resources.push(...caller.resources.map((resource) => ({ id: resource.id, actions: [...resource.actions] })));
  } else {
    for (const requestedResource of requested.resources) {
      const callerResource = caller.resources.find((resource) => resource.id === requestedResource.id);
      if (callerResource === undefined) {
        throw new ScopeError(`a child scope cannot reach a resource the caller cannot: ${requestedResource.id}`);
      }
      for (const action of requestedResource.actions) {
        if (!callerResource.actions.includes(action)) {
          throw new ScopeError(
            `a child scope cannot widen ${requestedResource.id} to ${action}; the caller has ${callerResource.actions.join(", ")}`,
          );
        }
      }
      resources.push({ id: requestedResource.id, actions: [...requestedResource.actions] });
    }
  }

  return {
    id: `${caller.id}/child`,
    principalId: caller.principalId,
    parentScopeRef: caller.id,
    toolNames: narrowList("tool names", caller.toolNames, requested.toolNames),
    commandPaths: narrowCommandPaths(caller.commandPaths, requested.commandPaths),
    resources,
    mayInvoke: caller.mayInvoke && (requested.mayInvoke ?? true),
    messageRecipientIds: narrowList("message recipients", caller.messageRecipientIds, requested.messageRecipientIds),
    presentationRecipientIds: narrowList(
      "presentation recipients",
      caller.presentationRecipientIds,
      requested.presentationRecipientIds,
    ),
  };
}
