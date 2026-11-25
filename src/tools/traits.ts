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
  /**
   * The code a CLI classifies this by.
   *
   * `docs/run-lifecycle.md` §Run Executable gives 3 to "an unavailable host" and 5 to "a rejected
   * action". A command whose traits are unresolved or whose scope does not admit it is the second: the
   * host answered, and the answer was no — retrying runs the same refused command. Without a code the
   * refusal arrived as prose the classifier could not read, and `ohara tool` reported an unavailable
   * host while `_` reported the same refusal as a rejected action.
   */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TraitError";
    this.code = code;
  }
}

/** A node whose effects are exactly `["read"]` is declared read-only. */
export function isDeclaredReadOnly(traits: CommandTraits): boolean {
  return traits.effects.length === 1 && traits.effects[0] === "read";
}

/**
 * Rejects a node the scope does not admit, before invocation.
 *
 * A node whose traits cannot be resolved is unavailable rather than defaulted to read-only, and that
 * check runs whether or not a scope is supplied: it is a fact about the command, not about the caller.
 *
 * No scope means the caller has no execution to answer for. The two comparisons below are then skipped
 * rather than run against a scope invented from the very traits they would check — a scope that admits
 * everything its entries declare is not a grant, and presenting one as the caller's authority would be
 * the blanket permission `docs/tool-execution.md` §Capability enforcement exists to prevent. A caller in
 * that position admits every registered path, and says so.
 */
export function checkTraits(input: { traits: CommandTraits; scope?: TraitScope }): void {
  const { traits, scope } = input;
  if (traits.effects.length === 0) {
    throw new TraitError("unresolved_traits", "the command's traits cannot be resolved; it is unavailable rather than read-only");
  }
  if (scope === undefined) return;

  // `docs/tool-execution.md` §Command Traits keeps these two apart: an effect set that changes state is
  // outside what a read-only scope admits, and a resource class the scope does not grant is outside what
  // it reaches. They are different repairs, so they are different codes.
  if (!isDeclaredReadOnly(traits) && !scope.admitsStateChanging) {
    throw new TraitError("state_changing_not_admitted", "the scope admits only read-only commands and this command is state-changing");
  }

  for (const resourceClass of traits.resourceClasses) {
    if (!scope.resourceClasses.includes(resourceClass)) {
      throw new TraitError("resource_class_not_granted", `the scope does not grant the resource class ${resourceClass}`);
    }
  }
}
