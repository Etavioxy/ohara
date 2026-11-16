import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExtensionService } from "../../../src/pi/extensions.js";
import { GrantRegistry } from "../../../src/pi/installation-grant.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-grant-wiring-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/pi-extensions.md` §Installation credential: the grant is what separates "the
 * host may run a recorded command" from "anyone who can type `ohara pi install` may run
 * one". The two modules exist separately — the registry issues and expires, the service
 * enforces — so the wiring between them is the thing worth checking.
 */
describe("the grant registry and the extension service", () => {
  it("lets an install run only while the conversation's grant is live", async () => {
    const dataRoot = await root();
    const registry = new GrantRegistry({ clock: () => "2026-01-02T09:00:00.000Z" });
    const ran: string[] = [];
    const service = new ExtensionService({
      dataRoot,
      fetchPolicy: { allowedHosts: ["github.com"], timeoutMs: 1_000 },
      conversationId: "c1",
      runCommand: async (command) => {
        ran.push(command);
        return { exitCode: 0, stdout: "" };
      },
      grantAllows: (grantId, extensionId, field, conversationId) =>
        registry.allows(grantId, extensionId, field, conversationId),
    });

    await service.execute({ kind: "add", extensionId: "fetch", source: { kind: "github", location: "https://github.com/x/fetch" } });
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });
    await service.execute({
      kind: "commands",
      extensionId: "fetch",
      grantId: grant.grantId,
      commands: { install: "pnpm i", update: "git pull" },
    });

    const installed = await service.execute({ kind: "install", extensionId: "fetch", grantId: grant.grantId });
    expect(installed).toMatchObject({ state: "installed" });
    expect(ran).toEqual(["pnpm i"]);

    // The conversation ends, and the same command is refused without the command having
    // run again: the grant's lifetime is the operation's lifetime.
    registry.endConversation("c1");
    await expect(
      service.execute({ kind: "update", extensionId: "fetch", grantId: grant.grantId }),
    ).rejects.toThrow();
    expect(ran).toEqual(["pnpm i"]);
  });

  it("refuses a grant issued for another extension, even though it is live", async () => {
    const dataRoot = await root();
    const registry = new GrantRegistry({ clock: () => "2026-01-02T09:00:00.000Z" });
    const ran: string[] = [];
    const service = new ExtensionService({
      dataRoot,
      fetchPolicy: { allowedHosts: ["github.com"], timeoutMs: 1_000 },
      conversationId: "c1",
      runCommand: async (command) => {
        ran.push(command);
        return { exitCode: 0, stdout: "" };
      },
      grantAllows: (grantId, extensionId, field, conversationId) =>
        registry.allows(grantId, extensionId, field, conversationId),
    });

    await service.execute({ kind: "add", extensionId: "fetch", source: { kind: "github", location: "https://github.com/x/fetch" } });
    await service.execute({ kind: "add", extensionId: "other", source: { kind: "github", location: "https://github.com/x/other" } });
    // A grant for `other` cannot record commands on `fetch`: the scoping is per extension.
    const grant = registry.issue({ extensionId: "other", conversationId: "c1", lifetimeMs: 60_000 });

    await expect(
      service.execute({
        kind: "commands",
        extensionId: "fetch",
        grantId: grant.grantId,
        commands: { install: "x", update: "y" },
      }),
    ).rejects.toThrow();
    expect(ran).toEqual([]);
  });
});

/**
 * The wiring has to carry the conversation, not just the grant id. A service constructed
 * for one conversation that authorized another's grant would make the scoping rule true
 * in the registry and false in the thing that acts.
 */
describe("the service's conversation", () => {
  it("refuses a grant issued for a different conversation than the service's", async () => {
    const dataRoot = await root();
    const registry = new GrantRegistry({ clock: () => "2026-01-02T09:00:00.000Z" });
    const ran: string[] = [];
    const service = new ExtensionService({
      dataRoot,
      fetchPolicy: { allowedHosts: ["github.com"], timeoutMs: 1_000 },
      // This service runs for `c2`.
      conversationId: "c2",
      runCommand: async (command) => {
        ran.push(command);
        return { exitCode: 0, stdout: "" };
      },
      grantAllows: (grantId, extensionId, field, conversationId) =>
        registry.allows(grantId, extensionId, field, conversationId),
    });

    await service.execute({ kind: "add", extensionId: "fetch", source: { kind: "github", location: "https://github.com/x/fetch" } });
    // A live grant for `c1`.
    const grant = registry.issue({ extensionId: "fetch", conversationId: "c1", lifetimeMs: 60_000 });

    await expect(
      service.execute({
        kind: "commands",
        extensionId: "fetch",
        grantId: grant.grantId,
        commands: { install: "pnpm i", update: "git pull" },
      }),
    ).rejects.toThrow();
    expect(ran).toEqual([]);
  });
});
