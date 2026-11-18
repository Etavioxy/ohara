/**
 * Binds the recursive runtime's scope questions to the host's records.
 *
 * The runtime asks three questions — what scope does this caller hold, is the
 * requested scope a narrowing of it, and what is its parent chain — and each is a
 * host question. Answering them here keeps the runtime from reading authority
 * from a request, and keeps the three answers coming from one place.
 *
 * Resolving a scope means reading the scope the reference names. Comparing
 * references as strings answers a different question: two references that name
 * the same authority need not share a prefix, and one reference can share a
 * prefix with another while naming something wider.
 */

import type { ExecutionStore } from "../storage/execution-store.js";
import type { ScopeStore } from "../storage/scopes.js";
import { resolveScope, type CapabilityScope } from "../tools/scope.js";

export interface HostScopeResolutionOptions {
  store: ExecutionStore;
  scopes: ScopeStore;
}

export interface HostScopeResolution {
  /** The scope reference of the caller's active generation. */
  callerScopeOf(executionId: string): string | undefined;
  /** Intersects the caller's scope with the requested one, refusing a widening. */
  intersectScope(callerScopeRef: string, requestedScopeRef: string): string;
  /** The persisted ancestor chain, from the parent upward. */
  parentChainOf(executionId: string): string[];
}

export function hostScopeResolution(options: HostScopeResolutionOptions): HostScopeResolution {
  const { store, scopes } = options;

  /**
   * The scope an execution holds, or its caller's when it holds none of its own.
   *
   * One function rather than a special case at one call site: a child the host creates
   * has no generation row until its session exists, and the answer to "what may it do"
   * is the same answer its caller gets.
   */
  const callerScopeOf = (executionId: string): string | undefined => {
    const generation = store.readExecution(executionId)?.activeGeneration;
    if (generation === undefined) return undefined;
    const row = store
      .readGenerations(executionId)
      .find((candidate) => candidate.generation === generation);
    if (row !== undefined) return row.scopeRef;
    // A child the host creates holds no generation row until its session exists, and
    // `execution_generations.session_id` is unique, so a placeholder row would collide
    // with every other execution that has not opened one. An execution with no row of its
    // own is one whose launch has not resolved its scope yet; what it may do is what its
    // caller was granted, because a child narrows a scope and never widens it.
    const parent = store.readExecution(executionId)?.parentId;
    return parent === undefined ? undefined : callerScopeOf(parent);
  };

  return {
    callerScopeOf,

    intersectScope: (callerScopeRef, requestedScopeRef) => {
      const caller = scopes.require(callerScopeRef);
      // `docs/rlm-runtime.md` §Invocation Interface: a requested scope "may narrow, never
      // widen". A caller that names none is not asking for the empty scope — that is
      // authority nobody granted — it is asking for nothing narrower than its own, so the
      // answer is the caller's scope. The empty string used to be read as a reference,
      // which made every invocation that omitted `scopeRef` fail as `launch_rejected`.
      if (requestedScopeRef.length === 0) return callerScopeRef;
      const requested = scopes.read(requestedScopeRef);
      // A requested reference the host holds no scope for is not a narrowing of
      // anything: it names authority the host never granted, so the child is
      // refused rather than handed the caller's scope under another name.
      if (requested === undefined) {
        throw new Error(`the requested scope is not a published scope: ${requestedScopeRef}`);
      }
      return narrowedReference(caller, requested, requestedScopeRef);
    },

    parentChainOf: (executionId) => chainOf(store, executionId),
  };
}

/**
 * Intersects the two scopes and reports the reference the child runs under.
 *
 * The requested scope is published already narrowed; the intersection is what
 * proves it is. A requested scope that is wider than the caller's is refused by
 * `resolveScope`, so a published scope cannot become a way to widen.
 */
function narrowedReference(
  caller: CapabilityScope,
  requested: CapabilityScope,
  requestedScopeRef: string,
): string {
  resolveScope(caller, {
    toolNames: requested.toolNames,
    commandPaths: requested.commandPaths,
    resources: requested.resources,
    // `mayInvoke` is intersected, so the value to pass is the intersection the
    // child asks for; asking for the caller's value changes nothing.
    mayInvoke: requested.mayInvoke,
    messageRecipientIds: requested.messageRecipientIds,
    presentationRecipientIds: requested.presentationRecipientIds,
  });
  return requestedScopeRef;
}

/** Walks the persisted parent chain, rejecting a cycle rather than looping. */
function chainOf(store: ExecutionStore, executionId: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>([executionId]);
  let current = store.readExecution(executionId);
  while (current?.parentId !== undefined) {
    if (seen.has(current.parentId)) {
      throw new Error(`the persisted parent chain is cyclic at ${current.parentId}`);
    }
    seen.add(current.parentId);
    chain.push(current.parentId);
    current = store.readExecution(current.parentId);
  }
  return chain;
}
