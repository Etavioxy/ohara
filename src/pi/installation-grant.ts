/**
 * The grants an assisted-installation conversation carries.
 *
 * `docs/pi-extensions.md` §Installation credential: "The grant is issued when the
 * application opens the assisted-installation conversation and is injected into that
 * conversation's prompt. It is scoped to one extension and to the command fields… It
 * lives for the conversation that requested it and is discarded when that conversation
 * ends."
 *
 * Three decisions shape this module:
 *
 * - **In memory, never on disk.** "The grant is not a provider credential and is not
 *   stored in the configuration file." A grant that outlived its process would be a
 *   grant that outlived the conversation it was issued for.
 * - **One refusal shape.** "The host does not explain which check failed, because that
 *   distinction only helps someone probing." So `allows` answers a boolean and nothing
 *   else; the detail is not available to the caller even by accident.
 * - **Scoped fields, not "the extension".** The field set is the command fields, because
 *   a grant that could write anything on its extension could rewrite its source.
 */

import { randomUUID } from "node:crypto";

/** The fields a grant may authorize. */
export const GRANTABLE_FIELDS = ["install", "update", "version", "hooks"] as const;

export type GrantableField = (typeof GRANTABLE_FIELDS)[number];

export interface InstallationGrant {
  grantId: string;
  extensionId: string;
  /** The only fields this grant may write. */
  fields: GrantableField[];
  issuedAt: string;
  expiresAt: string;
  /** Bound to the conversation that requested it. */
  conversationId: string;
}

export interface GrantRegistryOptions {
  clock(): string;
}

export class GrantRegistry {
  readonly #options: GrantRegistryOptions;
  readonly #grants = new Map<string, InstallationGrant>();

  constructor(options: GrantRegistryOptions) {
    this.#options = options;
  }

  /**
   * Issues one grant for one conversation.
   *
   * The lifetime is required rather than defaulted: how long an assisted installation
   * may take is the application's decision, and a registry that chose a number would make
   * that decision invisibly.
   */
  issue(input: { extensionId: string; conversationId: string; lifetimeMs: number }): InstallationGrant {
    const issuedAt = this.#options.clock();
    const grant: InstallationGrant = {
      grantId: randomUUID(),
      extensionId: input.extensionId,
      fields: [...GRANTABLE_FIELDS],
      issuedAt,
      expiresAt: new Date(Date.parse(issuedAt) + input.lifetimeMs).toISOString(),
      conversationId: input.conversationId,
    };
    this.#grants.set(grant.grantId, grant);
    return grant;
  }

  /**
   * Reports whether a grant authorizes a write **for the conversation making it**.
   *
   * The conversation is a parameter rather than something the registry infers, because
   * without it the id is a bearer token: "A grant that… was issued for a different
   * conversation is refused the same way", and a registry that only checked the id would
   * honour a grant handed to any other conversation that learned it.
   *
   * Every refusal is `false`, and the reasons are deliberately not distinguishable:
   * unknown, expired, wrong extension, wrong conversation and ended conversation all
   * answer the same way.
   */
  allows(grantId: string, extensionId: string, field: GrantableField, conversationId: string): boolean {
    const grant = this.#grants.get(grantId);
    if (grant === undefined) return false;
    if (grant.extensionId !== extensionId) return false;
    if (grant.conversationId !== conversationId) return false;
    if (!grant.fields.includes(field)) return false;
    // An expired grant is removed rather than merely refused, so a later read cannot
    // observe it at all.
    if (Date.parse(this.#options.clock()) >= Date.parse(grant.expiresAt)) {
      this.#grants.delete(grantId);
      return false;
    }
    return true;
  }

  /**
   * Reports whether a grant is still issued.
   *
   * For the application's own bookkeeping — showing what it handed a conversation — and
   * not a second authorization path: a caller that used this to decide a write would be
   * deciding on "exists" rather than "authorizes".
   */
  isIssued(grantId: string): boolean {
    return this.#grants.has(grantId);
  }

  /** Discards every grant one conversation was issued. */
  endConversation(conversationId: string): void {
    for (const [id, grant] of this.#grants) {
      if (grant.conversationId === conversationId) this.#grants.delete(id);
    }
  }
}
