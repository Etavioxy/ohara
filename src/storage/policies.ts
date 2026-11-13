/**
 * Evaluates resource policies.
 *
 * A policy holds grants for principals and resource actions. Derived policies
 * retain inherited policy references and require all of them to authorize
 * access; evaluation resolves their current revisions, so revocation propagates
 * to derived content. Cyclic inheritance is rejected.
 *
 * Denial and unavailability are indistinguishable to unauthorized callers.
 */

import type { ExecutionStore } from "./execution-store.js";

export type ResourceAction = "read" | "write" | "invoke" | "control" | "present";

export interface PolicyGrant {
  principalId: string;
  resourceId: string;
  actions: ResourceAction[];
}

export interface PolicyInput {
  id: string;
  grants: PolicyGrant[];
  inheritedRefs: string[];
}

export interface PolicyRow extends PolicyInput {
  revision: string;
}

export class PolicyStore {
  readonly #store: ExecutionStore;

  constructor(store: ExecutionStore) {
    this.#store = store;
  }

  /** Publishes a new revision, rejecting cyclic inheritance. */
  publish(input: PolicyInput): PolicyRow {
    const current = this.current(input.id);
    const revision = current === undefined ? "1" : String(Number(current.revision) + 1);

    for (const inherited of input.inheritedRefs) {
      if (this.#reaches(inherited, input.id)) {
        throw new Error(`cyclic policy inheritance: ${input.id} -> ${inherited}`);
      }
    }

    this.#store.run(
      `insert into policies (id, revision, grants_json, inherited_refs_json) values (?, ?, ?, ?)`,
      input.id,
      revision,
      JSON.stringify(input.grants),
      JSON.stringify(input.inheritedRefs),
    );
    return { ...input, revision };
  }

  current(id: string): PolicyRow | undefined {
    const row = this.#store.query<Record<string, unknown>>(
      `select * from policies where id = ? order by cast(revision as integer) desc limit 1`,
      id,
    )[0];
    return row === undefined ? undefined : this.#toRow(row);
  }

  /**
   * A fingerprint of every policy's current revision.
   *
   * A cursor is bound to this value: when any policy advances, the fingerprint
   * changes and a cursor issued under the old one is refused, so a client cannot
   * replay a projection authorized under a policy that has since been revoked.
   */
  currentRevision(): string {
    const rows = this.#store.query<Record<string, unknown>>(
      `select id, max(cast(revision as integer)) as revision from policies group by id order by id`,
    );
    return rows.map((row) => `${String(row["id"])}@${String(row["revision"])}`).join(",");
  }

  revision(id: string, revision: string): PolicyRow | undefined {
    const row = this.#store.query<Record<string, unknown>>(
      `select * from policies where id = ? and revision = ?`,
      id,
      revision,
    )[0];
    return row === undefined ? undefined : this.#toRow(row);
  }

  /** Evaluates the current revision of `policyId`. */
  authorizes(policyId: string, principalId: string, resourceId: string, action: ResourceAction): boolean {
    return this.#evaluate(policyId, undefined, principalId, resourceId, action, new Set());
  }

  /**
   * Evaluates a historical read.
   *
   * The historical revision supplies the grant that applied when the content was
   * published, and the current revision must still authorize the same access.
   * Checking only the historical revision would let a revoked policy keep
   * granting access through an old reference.
   */
  authorizesRevision(
    policyId: string,
    revision: string,
    principalId: string,
    resourceId: string,
    action: ResourceAction,
  ): boolean {
    const historical = this.#evaluate(policyId, revision, principalId, resourceId, action, new Set());
    if (!historical) return false;
    return this.#evaluate(policyId, undefined, principalId, resourceId, action, new Set());
  }

  #evaluate(
    policyId: string,
    revision: string | undefined,
    principalId: string,
    resourceId: string,
    action: ResourceAction,
    visited: Set<string>,
  ): boolean {
    if (visited.has(policyId)) return false;

    const policy = revision === undefined ? this.current(policyId) : this.revision(policyId, revision);
    if (policy === undefined) return false;

    const granted = policy.grants.some(
      (grant) =>
        grant.principalId === principalId && grant.resourceId === resourceId && grant.actions.includes(action),
    );
    if (!granted) return false;

    for (const inherited of policy.inheritedRefs) {
      // The visited set is per path, not per evaluation: a diamond where two
      // siblings both inherit the same policy is not a cycle, and sharing one
      // set across siblings would deny it depending on traversal order.
      const path = new Set(visited);
      path.add(policyId);
      if (!this.#evaluate(inherited, undefined, principalId, resourceId, action, path)) {
        return false;
      }
    }
    return true;
  }

  #reaches(from: string, target: string, visited: Set<string> = new Set()): boolean {
    if (from === target) return true;
    if (visited.has(from)) return false;
    visited.add(from);
    const policy = this.current(from);
    if (policy === undefined) return false;
    return policy.inheritedRefs.some((inherited) => this.#reaches(inherited, target, visited));
  }

  #toRow(row: Record<string, unknown>): PolicyRow {
    return {
      id: String(row["id"]),
      revision: String(row["revision"]),
      grants: JSON.parse(String(row["grants_json"])) as PolicyGrant[],
      inheritedRefs: JSON.parse(String(row["inherited_refs_json"])) as string[],
    };
  }
}

/**
 * Evaluates access to a managed document.
 *
 * A managed document belongs to a collection resource, and policies attach to
 * both the collection and the member. Effective access intersects the resource
 * grant with the execution scope, so a grant the scope does not carry is not
 * access.
 */
export interface ManagedDocument {
  collectionId: string;
  memberId: string;
  collectionPolicyRef: string;
  memberPolicyRef: string;
  /**
   * The policy revisions that applied when the content was published.
   *
   * A historical read must satisfy both the revision that applied then and the
   * current one, so a policy that is later loosened cannot retroactively grant
   * access to content published under a stricter one.
   */
  collectionPolicyRevision?: string;
  memberPolicyRevision?: string;
}

export interface ScopeGrant {
  resourceId: string;
  actions: readonly ResourceAction[];
}

/** The resource registry `ManagedAccess` resolves policy references from. */
export interface ResourceSource {
  readResource(id: string): { id: string; kind: string; parentId?: string; policyRef: string } | undefined;
}

export class ManagedAccess {
  readonly #policies: PolicyStore;
  readonly #resources: ResourceSource;

  constructor(policies: PolicyStore, resources: ResourceSource) {
    this.#policies = policies;
    this.#resources = resources;
  }

  /**
   * Reports whether `principalId` may perform `action` on a stored member.
   *
   * The collection and member policies are read from the resource registry, so
   * the caller cannot supply the policy references it wants evaluated. An
   * unregistered member is denied rather than treated as unrestricted.
   *
   * `publishedRevision` names the policy revisions that applied when the content
   * was published. When it is given, the historical revision must authorize as
   * well, so a policy loosened afterwards does not retroactively grant access.
   */
  authorizesStored(
    memberId: string,
    principalId: string,
    action: ResourceAction,
    scope: readonly ScopeGrant[],
    publishedRevision?: { collection: string; member: string },
  ): boolean {
    const member = this.#resources.readResource(memberId);
    if (member === undefined || member.kind !== "member" || member.parentId === undefined) return false;
    const collection = this.#resources.readResource(member.parentId);
    if (collection === undefined) return false;

    return this.#authorizesDocument(
      {
        collectionId: collection.id,
        memberId: member.id,
        collectionPolicyRef: collection.policyRef,
        memberPolicyRef: member.policyRef,
        ...(publishedRevision === undefined
          ? {}
          : {
              collectionPolicyRevision: publishedRevision.collection,
              memberPolicyRevision: publishedRevision.member,
            }),
      },
      principalId,
      action,
      scope,
    );
  }

  /**
   * Reports whether `principalId` may perform `action` on `document`.
   *
   * Both the collection policy and the member policy must authorize it, and the
   * execution scope must carry the same action on the same resource. When the
   * document names the revisions that applied at publication, the historical
   * revision must authorize as well: a policy that was loosened afterwards does
   * not retroactively grant access to content published under a stricter one.
   *
   * This is private: a caller that could name the policy references would choose
   * which policy gets evaluated, so the public entry point is `authorizesStored`,
   * which resolves them from the registry.
   */
  #authorizesDocument(
    document: ManagedDocument,
    principalId: string,
    action: ResourceAction,
    scope: readonly ScopeGrant[],
  ): boolean {
    const collectionGranted =
      document.collectionPolicyRevision === undefined
        ? this.#policies.authorizes(
            document.collectionPolicyRef,
            principalId,
            document.collectionId,
            action,
          )
        : this.#policies.authorizesRevision(
            document.collectionPolicyRef,
            document.collectionPolicyRevision,
            principalId,
            document.collectionId,
            action,
          );
    if (!collectionGranted) return false;

    const memberGranted =
      document.memberPolicyRevision === undefined
        ? this.#policies.authorizes(document.memberPolicyRef, principalId, document.memberId, action)
        : this.#policies.authorizesRevision(
            document.memberPolicyRef,
            document.memberPolicyRevision,
            principalId,
            document.memberId,
            action,
          );
    if (!memberGranted) return false;

    return scope.some((grant) => grant.resourceId === document.memberId && grant.actions.includes(action));
  }

  /**
   * Creating a member requires write authority on the collection.
   *
   * The collection policy is resolved from the registry, so the caller names the
   * collection rather than the policy that governs it.
   */
  authorizesCreation(
    collectionId: string,
    principalId: string,
    scope: readonly ScopeGrant[],
  ): boolean {
    const collection = this.#resources.readResource(collectionId);
    if (collection === undefined || collection.kind !== "collection") return false;

    const collectionGranted = this.#policies.authorizes(
      collection.policyRef,
      principalId,
      collection.id,
      "write",
    );
    if (!collectionGranted) return false;
    return scope.some((grant) => grant.resourceId === collection.id && grant.actions.includes("write"));
  }
}
