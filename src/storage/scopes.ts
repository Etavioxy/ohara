/**
 * Stores the Capability Scope an execution runs under.
 *
 * A scope's identity is a reference, and the reference is what a launch, a
 * generation row and a child's delegation all carry. Resolving the reference to
 * the scope is what makes the reference mean anything: a host that compared
 * references as strings could agree with itself while authorizing nothing.
 *
 * The store is the one place a scope is read and the one place it is written, so
 * a delegation check and a tool check cannot be answered from different copies.
 */

import type { ExecutionStore } from "./execution-store.js";
import type { CapabilityScope } from "../tools/scope.js";

export class ScopeStore {
  readonly #store: ExecutionStore;

  constructor(store: ExecutionStore) {
    this.#store = store;
  }

  /** Publishes a scope at its reference; a re-publish replaces it. */
  publish(reference: string, scope: CapabilityScope): void {
    this.#store.run(
      `insert into capability_scopes (reference, scope_json) values (?, ?)
       on conflict(reference) do update set scope_json = excluded.scope_json`,
      reference,
      JSON.stringify(scope),
    );
  }

  read(reference: string): CapabilityScope | undefined {
    const rows = this.#store.query<{ scope_json: string }>(
      `select scope_json from capability_scopes where reference = ?`,
      reference,
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    return JSON.parse(row.scope_json) as CapabilityScope;
  }

  /**
   * Reads a scope, reporting a reference that resolves to nothing.
   *
   * An unresolved reference is refused rather than defaulted to an empty scope:
   * an empty scope authorizes nothing, so a caller would see "denied" where the
   * real answer is "the host holds no such scope".
   */
  require(reference: string): CapabilityScope {
    const scope = this.read(reference);
    if (scope === undefined) {
      throw new Error(`the capability scope reference resolves to nothing: ${reference}`);
    }
    return scope;
  }
}
