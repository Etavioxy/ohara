import { describe, expect, it } from "vitest";
import { GrantRegistry } from "../../../src/pi/installation-grant.js";

/**
 * `docs/pi-extensions.md` §Installation credential: "The grant is issued when the
 * application opens the assisted-installation conversation and is injected into that
 * conversation's prompt. It is scoped to one extension and to the command fields, so a
 * compromised or confused Agent cannot use it to rewrite an unrelated extension or to
 * touch any other configuration."
 *
 * And: "A grant that has expired, that names a different extension, or that was issued
 * for a different conversation is refused the same way; the host does not explain which
 * check failed, because that distinction only helps someone probing."
 *
 * That last sentence is why every refusal here is one shape: a registry that answered
 * `expired` and `wrong_extension` separately would be a registry that told an attacker
 * which of the two they got right.
 */
describe("the installation grant registry", () => {
  const now = "2026-01-02T09:00:00.000Z";

  it("issues a grant scoped to one extension and its command fields", () => {
    const registry = new GrantRegistry({ clock: () => now });

    const grant = registry.issue({ extensionId: "fetch", conversationId: "conversation-1", lifetimeMs: 60_000 });

    expect(grant.extensionId).toBe("fetch");
    expect(grant.conversationId).toBe("conversation-1");
    // The command fields, and nothing else: a grant that could write any field would be a
    // grant that could rewrite an unrelated extension's source.
    expect(grant.fields).toEqual(["install", "update", "version", "hooks"]);
    expect(grant.expiresAt).toBe(new Date(Date.parse(now) + 60_000).toISOString());
  });

  it("authorizes the extension it names and refuses every other one", () => {
    const registry = new GrantRegistry({ clock: () => now });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });

    expect(registry.allows(grant.grantId, "fetch", "install", "c1")).toBe(true);
    // The same grant against another extension is the case the scoping exists for.
    expect(registry.allows(grant.grantId, "other", "install", "c1")).toBe(false);
  });

  it("refuses an expired grant", () => {
    let clock = "2026-01-02T09:00:00.000Z";
    const registry = new GrantRegistry({ clock: () => clock });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 1_000 });

    clock = "2026-01-02T09:00:02.000Z";

    expect(registry.allows(grant.grantId, "fetch", "install", "c1")).toBe(false);
  });

  it("refuses a grant whose conversation has ended", () => {
    const registry = new GrantRegistry({ clock: () => now });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });

    // "It lives for the conversation that requested it and is discarded when that
    // conversation ends." So ending the conversation is the discard, not a leak.
    registry.endConversation("c1");

    expect(registry.allows(grant.grantId, "fetch", "install", "c1")).toBe(false);
    expect(registry.isIssued(grant.grantId)).toBe(false);
  });

  it("refuses an unknown grant id without saying whether it was issued at all", () => {
    const registry = new GrantRegistry({ clock: () => now });

    // One answer for "never issued", "expired" and "wrong extension": the distinction is
    // exactly what a prober would use.
    expect(registry.allows("no-such-grant", "fetch", "install", "c1")).toBe(false);
  });

  it("keeps each conversation's grants apart", () => {
    const registry = new GrantRegistry({ clock: () => now });
    const first = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });
    const second = registry.issue({ extensionId: "fetch", conversationId: "c2", lifetimeMs: 60_000 });

    registry.endConversation("c1");

    // Ending one conversation does not revoke another's grant: a session that ended is
    // not every session.
    expect(registry.allows(first.grantId, "fetch", "install", "c1")).toBe(false);
    expect(registry.allows(second.grantId, "fetch", "install", "c2")).toBe(true);
  });
});

/**
 * `docs/pi-extensions.md` §Installation credential: "A grant that has expired, that names
 * a different extension, **or that was issued for a different conversation** is refused
 * the same way."
 *
 * The conversation is the part that turns a grant id from a bearer token into a scoped
 * capability: without it, any conversation that learned another's id could use it.
 */
describe("a grant is bound to its conversation", () => {
  const now = "2026-01-02T09:00:00.000Z";

  it("refuses a live grant presented by another conversation", () => {
    const registry = new GrantRegistry({ clock: () => now });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });

    expect(registry.allows(grant.grantId, "fetch", "install", "c1")).toBe(true);
    // The id is correct, the extension is correct, the field is correct, and it is still
    // refused: this is the check that a leak cannot satisfy.
    expect(registry.allows(grant.grantId, "fetch", "install", "c2")).toBe(false);
  });

  it("refuses after the conversation ends even for that same conversation", () => {
    const registry = new GrantRegistry({ clock: () => now });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });

    registry.endConversation("c1");

    expect(registry.allows(grant.grantId, "fetch", "install", "c1")).toBe(false);
  });
});
