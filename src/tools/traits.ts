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
 * Derives the trait scope from the resource classes a scope grants.
 *
 * The input is the granted resource classes, not a capability scope's resource
 * ids: a command's traits name classes such as `filesystem` or `network`, while a
 * capability scope's resources name concrete resources such as `memory:notes`.
 * Passing one where the other is expected would compare two namespaces that never
 * intersect, so the caller names the classes explicitly.
 */
export function traitScopeOf(granted: {
  resourceClasses: readonly string[];
  admitsStateChanging: boolean;
}): TraitScope {
  return {
    admitsStateChanging: granted.admitsStateChanging,
    resourceClasses: [...granted.resourceClasses],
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
