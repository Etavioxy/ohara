/**
 * Checks declared Command Traits before invocation.
 *
 * Traits are declared evidence, not authority: they narrow what a scope
 * permits and never widen it. A command declaring `read` still runs under the
 * execution's filesystem and network restrictions, so an incorrect declaration
 * cannot become the sole safety mechanism.
 */

export type CommandEffect = "read" | "write" | "network" | "process";

export interface CommandTraits {
  effects: CommandEffect[];
  resourceClasses: string[];
}

export interface TraitScope {
  admitsStateChanging: boolean;
  resourceClasses: readonly string[];
}

/**
 * Derives the trait scope from a capability scope.
 *
 * A scope admits state-changing commands only when it grants the resource
 * classes those commands reach; the two are read from the same scope so a
 * caller cannot widen one without the other.
 */
export function traitScopeOf(scope: {
  resources: { id: string; actions: readonly string[] }[];
}): TraitScope {
  const resourceClasses = scope.resources.map((resource) => resource.id);
  return {
    admitsStateChanging: scope.resources.some((resource) => resource.actions.includes("write")),
    resourceClasses,
  };
}

export class TraitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraitError";
  }
}

/** A node whose effects are exactly `["read"]` is declared read-only. */
export function isDeclaredReadOnly(traits: CommandTraits): boolean {
  return traits.effects.length === 1 && traits.effects[0] === "read";
}

/**
 * Rejects a node the scope does not admit, before invocation.
 *
 * A node whose traits cannot be resolved is unavailable rather than defaulted
 * to read-only.
 */
export function checkTraits(input: { traits: CommandTraits; scope: TraitScope }): void {
  const { traits, scope } = input;
  if (traits.effects.length === 0) {
    throw new TraitError("the command's traits cannot be resolved; it is unavailable rather than read-only");
  }

  if (!isDeclaredReadOnly(traits) && !scope.admitsStateChanging) {
    throw new TraitError("the scope admits only read-only commands and this command is state-changing");
  }

  for (const resourceClass of traits.resourceClasses) {
    if (!scope.resourceClasses.includes(resourceClass)) {
      throw new TraitError(`the scope does not grant the resource class ${resourceClass}`);
    }
  }
}
